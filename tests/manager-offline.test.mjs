import {it,expect,vi} from 'vitest';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generateKeyPairSync,randomUUID,sign,createPublicKey} from 'node:crypto';
import {enrollment} from '../scripts/tenant-enrollment';
import {spki} from '../src/lib/offlineTrust';
import {digest} from '../src/lib/offlinePackage';
import {makeExport,exportOptions} from '../src/services/offlineExport';
import {Vault} from '../desktop/vault.mjs';
import tenantCopy from '../desktop/ops/tenant-copy.mjs';

const ctx=vi.hoisted(()=>({}));
vi.mock('@/db',()=>({activeDatabaseDriver:'postgres',pool:{connect:async()=>ctx.client,query:async()=>({rows:[]})}}));
vi.mock('@/services/access',()=>({getEmployeeContext:async()=>ctx.actor}));
// Windows lacks POSIX mode bits. Only emulate the private PEM's permissions there.
vi.mock('node:fs/promises',async importOriginal=>{
 const fs=await importOriginal();
 return {...fs,stat:async p=>{const s=await fs.stat(p);if(process.platform==='win32'&&String(p).endsWith('sign.pem'))s.mode &= ~0o077;return s}};
});
it('two manager sessions, isolated signing, PDF, refresh, vault and authenticated recovery',async()=>{
 const root=await (await import('node:fs/promises')).realpath(fs.mkdtempSync(join(tmpdir(),'hekmat-')));
 const platform=generateKeyPairSync('ed25519'),pub=join(root,'root.pem');
 fs.writeFileSync(pub,platform.publicKey.export({format:'pem',type:'spki'}));
 const password='Synthetic-Only-1405',input={password,modules:['contracts','finance'],pdfs:true};
 const protect={encryptStringAsync:async s=>Buffer.from(s),decryptStringAsync:async b=>({result:b.toString()})};
 const v=new Vault(join(root,'profile-a'),protect,platform.publicKey,'platform');
 const w=new Vault(join(root,'profile-b'),protect,platform.publicKey,'platform');
 await v.init();await w.init();
 let first,firstCert,prior,clock=Date.now()-20000;
 try{
 for(const [slot,id] of [[1,'alpha'],[2,'bravo']]){
  const tenant='ws-'+id,dir=join(root,'instances',id);
  fs.mkdirSync(dir,{recursive:true});
  const req=await enrollment(root,id,pub);
  expect(Object.keys(req).sort()).toEqual(['atelier','fingerprint','issued','publicPem']);
  if(firstCert)await expect(enrollment(root,id,pub,firstCert)).rejects.toThrow();
  const body=Buffer.concat([Buffer.from('HEKROOT1'+tenant),spki(createPublicKey(req.publicPem))]);
  const cert=Buffer.concat([body,sign(null,body,platform.privateKey)]).toString('base64');
  firstCert ||= cert;
  expect((await enrollment(root,id,pub,cert)).issued).toBe(true);
  expect((await enrollment(root,id,pub)).fingerprint).toBe(req.fingerprint);
  const pdf=Buffer.from('%PDF-1.7\n'+id+'\n%%EOF'),hash=digest(pdf),contract=randomUUID();
  const archive=join(root,tenant);
  fs.mkdirSync(archive);
  fs.writeFileSync(join(archive,hash+'.pdf'),pdf);
  fs.writeFileSync(join(archive,'issued.json'),JSON.stringify([{id:contract,kind:'official',atelier:tenant,serial:'1101',revision:'rev',sha256:hash}]));
  for(const [k,val] of Object.entries({HEKMAT_OFFLINE_MANAGERS:'true',PLATFORM_CONTROL_ONLY:'false',HEKMAT_OFFLINE_ENABLED:'true',ATELIER_WORKSPACE_ID:id,
    DATABASE_URL:'postgres://role@localhost/'+id,HEKMAT_OFFLINE_FINGERPRINT:req.fingerprint,HEKMAT_ROOT_PUBLIC_FILE:pub,
    HEKMAT_TENANT_CERT:join(dir,'offline','tenant.cert'),HEKMAT_OFFLINE_SIGNING_KEY_FILE:join(dir,'offline','sign.pem'),
    HEKMAT_OFFLINE_PDF_ARCHIVE:root,HEKMAT_INSTALLER_DIR:root,HEKMAT_SHA_0:'a'.repeat(64)}))vi.stubEnv(k,val);
  let bound=id,batch=[];
  ctx.client={release(){},async query(q){
   if(q.includes('to_regclass'))return {rows:[{bound:true}]};
   if(q.includes('pg_catalog.pg_roles'))return {rows:[{workspace:bound,database:id,role:'role',restricted:true}]};
   if(q.includes('transaction_timestamp'))return {rows:[{ts:new Date(clock+=1000)}]};
   if(q.includes('max(created_at)'))return {rows:[{time:null}]};
   if(q.includes('encode(sha256'))return {rows:[{id:contract,revision:'rev'}]};
   if(q.startsWith('DECLARE'))batch=[{id:contract,title:id,date:new Date(),...(q.includes('UNION ALL')?{amount:'10',kind:'contract'}:{serial:'1101',status:'signed'})}];
   return {rows:q.startsWith('FETCH')?batch.splice(0):[]};
  }};
  ctx.actor={employeeName:id,employeeId:randomUUID(),permissions:new Set(['*']),roleCode:'admin'};
  const options=await exportOptions();
  expect(options.downloads.length).toBe(1);
  first ||= options.downloads;expect(options.downloads).toEqual(first);
  bound='other';await expect(makeExport(input)).rejects.toThrow();bound=id;
  const file=join(root,id+'.hekmat');
  fs.writeFileSync(file,(await makeExport(input)).result);
  if(slot===2)await expect(v.importFile(file,password,password)).rejects.toThrow();
  const vault=slot===1?v:w;
  await vault.importFile(file,password,password);
  expect(vault.active.atelier).toBe(tenant);
  expect(vault.active.data.contracts[0].title).toBe(id);
  expect(Buffer.from(vault.active.pdfs[0].bytes,'base64')).toEqual(pdf);
  fs.writeFileSync(file,(await makeExport(input)).result);
  await vault.importFile(file,password,password,true);
  expect(vault.archives.length).toBe(2);
  for(const roleCode of ['secretary','employee','platform_admin']){
    ctx.actor.roleCode=roleCode;await expect(makeExport(input)).rejects.toThrow();await expect(exportOptions()).rejects.toThrow();
  }
  ctx.actor=null;await expect(makeExport(input)).rejects.toThrow();
  const copy=tenantCopy(id,slot),pw=Buffer.from('isolated-test-password-only'),out=join(root,id+'.hkb');
  for(const [n,p] of copy.fixed.entries()){
    fs.mkdirSync(join(root,p,'..'),{recursive:true});
    fs.copyFileSync([join(dir,'offline','sign.pem'),join(dir,'offline','tenant.cert'),pub][n],join(root,p));
  }
  fs.cpSync(archive,join(root,copy.archive),{recursive:true});
  copy.pack(root,out,pw);
  expect(copy.unpack(out,pw,join(root,id+'-restore'))).toEqual(copy.inventory(root));
  if(prior)expect(()=>copy.unpack(prior,pw)).toThrow();
  prior=out;
 }
 }finally{vi.unstubAllEnvs();fs.rmSync(root,{recursive:true,force:true})}
},30000);
