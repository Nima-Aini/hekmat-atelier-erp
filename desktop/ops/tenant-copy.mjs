import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);

const fs=require('node:fs'),path=require('node:path'),c=require('node:crypto'),assert=require('node:assert/strict');

const join=path.join,hash=b=>c.createHash('sha256').update(b).digest('hex'),MiB=1048576;
// Dedicated workspaces only. Legacy service and format are untouched.
function tenantCopy(id,slot){
 assert(/^[a-z][a-z0-9-]{1,39}$/.test(id)&&!['legacy','platform'].includes(id)&&[1,2].includes(slot));
 const archive='var/lib/hekmat-atelier-slot-'+slot+'/'+id+'/issued/ws-'+id;
 const keys='var/lib/hekmat-atelier-live/state/instances/'+id+'/offline';
 const fixed=[keys+'/sign.pem',keys+'/tenant.cert','etc/hekmat/root.pem'];
 const base='/var/backups/hekmat-manager/'+id,secret='/run/hakmat-only/password';
const dateName=/^hakmat-\d{13}\.hkb$/;
const options={mode:0o600,flag:'wx',flush:true};

function regular(p,max=8*MiB){
 const s=fs.lstatSync(p);assert(s.isFile()&&s.nlink===1&&s.size>0&&s.size<=max,'unexpected file');
 if(process.platform==='linux')assert.equal(fs.realpathSync(p),path.resolve(p));
 return s.size;
}
function read(p){regular(p);return fs.readFileSync(p,{flag:fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)})}
function inventory(root){
 const d=join(root,archive);
 const files=[...fixed];
 if(root==='/' || fs.existsSync(d))assert.equal(fs.realpathSync(d),path.resolve(d));
 for(const n of (fs.existsSync(d)?fs.readdirSync(d):[]).sort()){
  assert(/^(issued\.json|scan\.json|[a-f0-9]{64}\.pdf)$/.test(n),'unexpected archive entry');
  files.push(archive+'/'+n);
 }
 assert(files.length<=4096);
 const entries=files.includes(archive+'/issued.json')?JSON.parse(read(join(d,'issued.json'))):[];
 assert(Array.isArray(entries)&&entries.length<=2000);
 for(const e of entries)assert(e.atelier==='ws-'+id&&e.kind==='official'&&/^[a-f0-9]{64}$/.test(e.sha256)&&files.includes(archive+'/'+e.sha256+'.pdf'),'invalid catalog');
 let total=0;
 const manifest=files.map(n=>{
  const p=join(root,n),size=regular(p);total+=size;assert(total<=258*MiB);
  const digest=hash(read(p));
  if(n.endsWith('.pdf'))assert.equal(path.basename(n),digest+'.pdf','PDF mismatch');
  return [n,size,digest];
 });
 return manifest;
}
function keyFor(password,salt){
 assert(password.length>=20&&password.length<=512);
 return c.scryptSync(password,salt,32,{N:65536,r:8,p:1,maxmem:96*MiB});
}
function block(key,index,data,decrypt=false){
 const iv=Buffer.alloc(12);iv.writeUInt32BE(index,8);
 const mode='aes-256-gcm',ctx=(decrypt?c.createDecipheriv:c.createCipheriv)(mode,key,iv,{authTagLength:16});
 ctx.setAAD(Buffer.from('HEKMAT/ws-'+id+'/v1'));
 if(decrypt){ctx.setAuthTag(data.subarray(-16));data=data.subarray(0,-16)}
 return Buffer.concat([ctx.update(data),ctx.final(),decrypt?Buffer.alloc(0):ctx.getAuthTag()]);
}
function pack(root,file,password,list=inventory(root)){
 const salt=c.randomBytes(32),key=keyFor(password,salt);
 const meta=block(key,0,Buffer.from(JSON.stringify(list)));
 const len=Buffer.alloc(4);len.writeUInt32BE(meta.length);
 const fd=fs.openSync(file,'wx',0o600);
 try{
  const put=b=>fs.writeFileSync(fd,b);
  put(Buffer.from('HKMBK001'));put(salt);put(len);put(meta);
  list.forEach(([n,size,digest],i)=>{
   const b=read(join(root,n));assert.equal(size,b.length);assert.equal(hash(b),digest);
   put(block(key,i+1,b));
  });fs.fsyncSync(fd);
 }finally{fs.closeSync(fd);key.fill(0)}
}
function unpack(file,password,target){
 const bytes=regular(file,1030*MiB),fd=fs.openSync(file,'r');
 let pos=0,created=false;
 const take=n=>{
  assert(Number.isSafeInteger(n)&&n>0&&n<=8*MiB+16&&pos+n<=bytes,'truncated');
  const buf=Buffer.alloc(n);
  for(let i=0;i<n;){const k=fs.readSync(fd,buf,i,n-i,pos);assert(k>0);i+=k;pos+=k}
  return buf;
 };
 try{
  assert.equal(take(8).toString(),'HKMBK001');
  const key=keyFor(password,take(32)),length=take(4).readUInt32BE();
  assert(length<=MiB);
  const list=JSON.parse(block(key,0,take(length),true));
  assert(Array.isArray(list)&&list.length>=3&&list.length<=4096);
  if(target){fs.mkdirSync(target,{mode:0o700});created=true}
  const seen=new Set();
  list.forEach(([n,size,digest],i)=>{
   assert(fixed.includes(n)||(path.posix.dirname(n)===archive&&/^(issued\.json|scan\.json|[a-f0-9]{64}\.pdf)$/.test(path.posix.basename(n))));
   assert(!seen.has(n)&&Number.isSafeInteger(size)&&size>0);seen.add(n);
   const b=block(key,i+1,take(size+16),true);assert.equal(hash(b),digest);
   if(target){const p=join(target,n);fs.mkdirSync(path.dirname(p),{recursive:true,mode:0o700});fs.writeFileSync(p,b,options)}
  });
  assert.equal(pos,bytes);key.fill(0);
  if(target)assert.deepEqual(inventory(target),list);
  return list;
 }catch(e){if(created)fs.rmSync(target,{recursive:true,force:true});throw e}
 finally{fs.closeSync(fd)}
}
function sum(p){
 const h=c.createHash('sha256'),fd=fs.openSync(p,'r'),b=Buffer.alloc(MiB);
 try{for(;;){const n=fs.readSync(fd,b);if(!n)break;h.update(b.subarray(0,n))}return h.digest('hex')}finally{fs.closeSync(fd)}
}
function room(p,size){
 const s=fs.statfsSync(p);assert(s.bavail*s.bsize>size+2200*MiB,'insufficient free disk');
}
function snapshots(){return fs.readdirSync(base).filter(n=>dateName.test(n)).sort().reverse()}
function backup(){
 const pw=read(secret),list=inventory('/'),size=list.reduce((s,x)=>s+x[1],0);
 room(base,size+MiB);
 const last=snapshots()[0];
 if(last){
   const old=unpack(join(base,last),pw);
   const names=new Set(list.map(x=>x[0]));
   for(const [name] of old)if(name.endsWith('.pdf')||name.endsWith('issued.json'))assert(names.has(name),'missing prior document');
 }
 const dest=join(base,'hakmat-'+Date.now()+'.hkb'),tmp=join(base,'.partial');
 if(fs.existsSync(tmp))fs.unlinkSync(tmp);
 try{
  pack('/',tmp,pw,list);assert.deepEqual(unpack(tmp,pw),list);assert.deepEqual(inventory('/'),list);
  assert(!fs.existsSync(dest));fs.renameSync(tmp,dest);
  const directory=fs.openSync(base,'r');try{fs.fsyncSync(directory)}finally{fs.closeSync(directory)}
  const all=snapshots();
  if(all.length>2){assert(unpack(join(base,all[1]),pw));for(const n of all.slice(2))fs.unlinkSync(join(base,n))}
  console.log('BACKUP AUTHENTICATED',dest);
  return dest;
 }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
}
function drill(file,keep){
 const pw=read(secret);
 room(base,regular(file,1030*MiB));
 const dir=join(base,'restore-'+Date.now());
 const list=unpack(file,pw,dir);
 if(keep){console.log('RECOVERED IN ISOLATION ONLY',dir);return}
 try{assert.deepEqual(list,inventory('/'));console.log('RESTORE MATCH',list.length,'files',sum(file))}
 finally{fs.rmSync(dir,{recursive:true,force:true})}
}
return {archive,keys,fixed,base,inventory,backup,unpack,pack,drill,snapshots,sum};
}
export default tenantCopy;
