'use strict';
const fs=require('node:fs'),path=require('node:path'),c=require('node:crypto'),os=require('node:os'),assert=require('node:assert/strict');
const pin=k=>c.createHash('sha256').update(k.export({type:'spki',format:'der'})).digest('hex');
function inspect(data,operator){
  const {atelier,label,publicPem,fingerprint,expires,proof,issued}=data;
  assert(issued===false&&typeof atelier==='string'&&/^ws-[a-z][a-z0-9-]{1,39}$/.test(atelier));
  assert(typeof label==='string'&&label.length>0&&label.length<=100&&!/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(label));
  assert(Number.isSafeInteger(expires)&&expires>Date.now()&&expires<=Date.now()+86520000);
  assert(typeof publicPem==='string'&&publicPem.startsWith('-----BEGIN PUBLIC KEY-----'));
  const pub=c.createPublicKey(publicPem);
  assert(pub.asymmetricKeyType==='ed25519'&&pin(pub)===fingerprint);
  const body=Buffer.from(JSON.stringify(['HEKMAT-ENROLL-1',atelier,label,fingerprint,expires]));
  assert(operator.asymmetricKeyType==='ed25519'&&c.verify(null,body,operator,Buffer.from(proof,'base64')));
  return {atelier,label,fingerprint,body:Buffer.concat([Buffer.from('HEKROOT1'+atelier),pub.export({type:'spki',format:'der'})])};
}
function issue(data,operator,root,expected,ledger){
  const {atelier,label,fingerprint,body}=inspect(data,operator);
  const platform=c.createPublicKey(root);
  assert(platform.asymmetricKeyType==='ed25519'&&pin(platform)===expected&&expected!==fingerprint);
  const cert=Buffer.concat([body,c.sign(null,body,root)]).toString('base64');
  const dest=path.join(ledger,atelier+'.hcert');
  fs.mkdirSync(ledger,{recursive:true,mode:0o700});
  if(!fs.existsSync(dest)){
    const tmp=dest+'.'+c.randomUUID();
    fs.writeFileSync(tmp,JSON.stringify({atelier,label,fingerprint,cert,approved:new Date().toISOString()}),{mode:0o600,flag:'wx',flush:true});
    try {fs.linkSync(tmp,dest)} finally {fs.unlinkSync(tmp)}
  }
  const old=JSON.parse(fs.readFileSync(dest,'utf8'));
  assert(old.atelier===atelier&&old.fingerprint===fingerprint&&old.cert===cert);
  return dest;
}
function main(){
  const [mode,file,requestHash]=process.argv.slice(2);
  const home=path.join(process.env.USERPROFILE,'AppData','Local','HekmatOwner');
  const operator=c.createPublicKey({key:fs.readFileSync(path.join(home,'operator-request.pub')),format:'der',type:'spki'});
  assert(file.endsWith('.hreq')&&fs.statSync(file).size<=4096);
  const bytes=fs.readFileSync(file),data=JSON.parse(bytes);
  const hash=c.createHash('sha256').update(bytes).digest('hex');
  const {atelier,label}=inspect(data,operator);
  if(mode==='preview')return console.log(JSON.stringify({atelier,label,hash}));
  assert(mode==='approve'&&hash===requestHash);
  for(const [name,ips] of Object.entries(os.networkInterfaces())){
    if(ips.some(ip=>!ip.internal))assert(name==='vEthernet (Default Switch)'&&ips.every(ip=>/^(fe80:|172\.(1[6-9]|2\d|3[01])\.|10\.|192\.168\.)/i.test(ip.address)));
  }
  const secret=Buffer.from(fs.readFileSync(0,'utf8').trim(),'base64');
  try{
    const root=c.createPrivateKey({key:fs.readFileSync('F:/HEKMAT-Secure/root-v2/platform-root-encrypted.pem'),passphrase:secret});
    console.log(issue(data,operator,root,'5014e08420aa7d5159c736fc4648ea67d88c4fd397bdc34f5ff78b945cf2dde2',path.join(home,'approved')));
  }finally{secret.fill(0)}
}
if(require.main===module)try{main()}catch{console.error('Approval unavailable');process.exitCode=1}
module.exports={inspect,issue,pin};
