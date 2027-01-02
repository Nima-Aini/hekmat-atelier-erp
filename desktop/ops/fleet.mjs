import {fresh,proofDir} from '../../src/lib/offlineProof.mjs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
// Root-owned coordinator. No tenant input is evaluated as a command.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process'),crypto=require('node:crypto');
import tenantCopy from './tenant-copy.mjs';
import {readArchiveScan} from '../archive-scan.mjs';
const __dirname=path.dirname(fileURLToPath(import.meta.url));
import {fileURLToPath} from 'node:url';
const base='/var/backups/hekmat-manager',live='/var/lib/hekmat-atelier-live';
const work=path.resolve(__dirname,'../..'),node='/opt/hekmat-atelier-live/node';
const [action,arg]=process.argv.slice(2);
process.umask(0o077);
assert(process.getuid()===0);
function json(p){
 const s=fs.lstatSync(p);assert(s.isFile()&&s.size<=16384&&!(s.mode&0o022)&&fs.realpathSync(p)===p);
 return JSON.parse(fs.readFileSync(p,'utf8'));
}
function folder(p,mode){
 if(!fs.existsSync(p)){fs.mkdirSync(p);fs.chmodSync(p,mode)}
 const s=fs.lstatSync(p);assert(s.isDirectory()&&s.uid===0&&(s.mode&0o777)===mode);
}
function job(slot){
 const dir=live+'/slots/'+slot;
 if(!fs.existsSync(dir+'/workspace.json')||!fs.existsSync(dir+'/offline.json'))return;
 const spec=json(dir+'/workspace.json'),info=json(dir+'/offline.json'),id=spec.id;
 const copy=tenantCopy(id,slot),state=json(live+'/state/'+id+'.json');
 if(state.status!=='ACTIVE'||state.slot!==slot||state.generation!==spec.generation||info.id!==id)return;
 const key=crypto.createPublicKey(info.pem).export({format:'der',type:'spki'});
 assert.equal(crypto.createHash('sha256').update(key).digest('hex'),info.fingerprint);
 assert.equal(fs.readFileSync('/'+copy.keys+'/sign.pem','utf8'),info.pem);
 assert.equal(fs.readFileSync('/'+copy.keys+'/tenant.cert').toString('base64'),info.cert);
 const db=new URL(spec.databaseUrl),suffix=id.replaceAll('-','_');
 assert(db.host==='127.0.0.1:55432'&&db.pathname==='/hekmat_atelier_'+suffix&&db.username==='hekmat_role_'+suffix&&!db.search&&!db.hash);
 const home='/var/lib/hekmat-atelier-slot-'+slot+'/'+id;
 assert(Number.isFinite(Date.parse(info.since)));
 const proof=proofDir+'/'+id+'-'+info.fingerprint;
 const boot=fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim();
 assert(/^[a-f0-9-]{36}$/.test(boot));
 const binding={id,slot,generation:spec.generation,fingerprint:info.fingerprint};
 let initial=true;
 try{
  const stat=fs.lstatSync(proof);
  initial=stat.uid!==0||stat.nlink!==1||(stat.mode&0o777)!==0o644||
   !fresh(json(proof),binding,boot,stat.mtimeMs,Date.now(),30);
 }catch{ /* Require authenticated recovery before replacing an invalid receipt. */ }
 if(action==='archive'){
  const chrome=fs.readFileSync('/etc/hekmat/archive/hakmat.env','utf8').match(/^HEKMAT_CHROMIUM=(.+)$/m);
  const browser=JSON.parse(chrome[1]);assert(/^\/[a-zA-Z0-9_./-]+$/.test(browser));
  const env={DATABASE_URL:db.href,DB_DRIVER:'postgres',ATELIER_WORKSPACE_ID:id,ATELIER_OFFICIAL_TEMPLATE_DIR:home+'/templates',
    HEKMAT_ARCHIVE_ENABLED:'true',HEKMAT_ARCHIVE_FROM:info.since,HEKMAT_OFFLINE_PDF_ARCHIVE:home+'/issued',
    HEKMAT_ARCHIVE_MIB:'256',HEKMAT_CHROMIUM:browser};
  const target=home+'/issued';
  assert(fs.realpathSync(home)===home);
  if(!fs.existsSync(target)){
    const user='hekmat-at-s'+slot;
    execFileSync('/usr/sbin/runuser',['-u',user,'--','/usr/bin/mkdir','-m700',target]);
  }
  assert(fs.realpathSync(target)===target);
  const tmp=fs.mkdtempSync('/run/hekmat-batch-');
  try{
   fs.writeFileSync(tmp+'/job',Object.entries(env).map(([k,v])=>k+'='+JSON.stringify(v)).join('\n'),{flag:'wx',mode:0o600});
   execFileSync('systemd-run',['--quiet','--wait','--collect','--unit=hekmat-pdf-slot'+slot,'--uid=hekmat-at-s'+slot,'--working-directory='+work,
    ...['EnvironmentFile='+tmp+'/job','ReadWritePaths='+home+'/issued','ProtectSystem=strict','ProtectHome=yes','PrivateTmp=yes','NoNewPrivileges=yes',
     'InaccessiblePaths=/var/lib/hekmat-atelier-live /etc/hekmat','IPAddressDeny=any','IPAddressAllow=localhost','UMask=0077',
     'MemoryMax=768M','MemoryHigh=600M','RuntimeMaxSec=150s','TasksMax=160','CPUQuota=50%','Nice=12'].flatMap(x=>['-p',x]),
     node,'--import','tsx','desktop/archive.mjs'],{stdio:'ignore'});
  }finally{fs.rmSync(tmp,{recursive:true,force:true})}
 }
 // The same global lock and systemd budget cover first backup and restart recovery.
 if(action==='backup'||(action==='archive'&&initial)){
  folder(base,0o711);folder(proofDir,0o711);
  const scan=readArchiveScan('/'+copy.archive);
  assert(scan.state==='cycle_completed'||scan.state==='in_progress','initial archival pass required: invalid or missing scan marker');
  folder(copy.base,0o700);
  const dest=copy.backup();
  if(initial)copy.drill(dest,false);
  const sha256=copy.sum(dest);
  const tmpProof=proof+'.'+crypto.randomUUID();
  try{
   fs.writeFileSync(tmpProof,JSON.stringify({...binding,boot,sha256,verifiedAt:Date.now()}),{mode:0o600,flag:'wx',flush:true});
   fs.chmodSync(tmpProof,0o644);
   fs.renameSync(tmpProof,proof);
   const dir=fs.openSync(proofDir,'r');try{fs.fsyncSync(dir)}finally{fs.closeSync(dir)}
  }finally{fs.rmSync(tmpProof,{force:true})}
 }
 console.log(action,id,'ok');
}
if(action==='recover'){
 const copy=tenantCopy(arg,Number(process.argv[4]));
 assert(path.isAbsolute(process.argv[5]));copy.drill(process.argv[5],true);
}else{
 assert(['archive','backup'].includes(action));
 if(action==='backup'){folder(base,0o711);folder(proofDir,0o711)}
 for(const slot of [1,2]){
  try{job(slot)}catch{console.error(action,'slot',slot,'failed');process.exitCode=1}
 }
}
