import { generateKeyPairSync, createPublicKey, createPrivateKey, sign, randomUUID } from "node:crypto";
import { readFile, mkdir, writeFile, stat, link, unlink, lstat, rename } from "node:fs/promises";
import { join } from "node:path";
import { certificate, spki } from "../src/lib/offlineTrust";
import { digest } from "../src/lib/offlinePackage";
import { liveWorkspaceId } from "../src/lib/atelierLiveProvision";

// Publish only complete, flushed files. Concurrent writers cannot replace a key.
async function once(path:string,bytes:string|Buffer){
  const tmp=path+"."+randomUUID()+".tmp";
  await writeFile(tmp,bytes,{flag:"wx",mode:0o600,flush:true});
  try { await link(tmp,path); }
  catch(e){if((e as NodeJS.ErrnoException).code!=="EEXIST") throw e;}
  finally {await unlink(tmp);}
}
async function exists(file:string){
  try {const s=await lstat(file);if(!s.isFile())throw Error("unsafe file");return true}
  catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return false;throw e}
}
async function privateIdentity(path:string,allowNew:boolean){
  if(!(await exists(path))){
    if(!allowNew)throw Error("missing original identity");
    const pair=generateKeyPairSync("ed25519");
    await once(path,pair.privateKey.export({format:"pem",type:"pkcs8"}));
  }
  const key=createPrivateKey(await readFile(path));
  if(key.asymmetricKeyType!=="ed25519")throw Error("key type");
  return key;
}
export async function attest(state:string, info:Awaited<ReturnType<typeof enrollment>>, label:string){
  const pub=join(state,"operator-request.pub");
  const key=await privateIdentity(join(state,"operator-request.key"),!(await exists(pub)));
  const der=spki(createPublicKey(key));
  if(!(await exists(pub)))await once(pub,der);
  if(!(await readFile(pub)).equals(der))throw Error("operator identity changed");
  const expires=Date.now()+86400000;
  const body=JSON.stringify(["HEKMAT-ENROLL-1",info.atelier,label,info.fingerprint,expires]);
  return {...info,label,expires,proof:sign(null,Buffer.from(body),key).toString("base64")};
}
export async function enrollment(state: string, id: string, rootFile: string, signed?: string) {
  if (!liveWorkspaceId(id)) throw Error("workspace");
  const dir = join(state, "instances", id, "offline");
  const root = createPublicKey(await readFile(rootFile));
  const key = join(dir, "sign.pem"), cert = join(dir, "tenant.cert");
  const marker=join(dir,"identity.sha256");
  if(!(await lstat(dir).catch(e=>{if(e.code!=="ENOENT") throw e;return null}))){
    if(signed!==undefined)throw Error("request required");
    const pending=dir+".preparing";
    await mkdir(pending,{recursive:true,mode:0o700});
    if(!(await lstat(pending)).isDirectory())throw Error("unsafe directory");
    await privateIdentity(join(pending,"sign.pem"),true);
    await rename(pending,dir);
  }
  if(!(await lstat(dir)).isDirectory())throw Error("unsafe directory");
  const publicKey=createPublicKey(await privateIdentity(key,false));
  const fingerprint = digest(spki(publicKey));
  if(!(await exists(marker)))await once(marker,fingerprint);
  if((await readFile(marker,"utf8"))!==fingerprint)throw Error("identity changed");
  const check = (bytes: Buffer) => {
    const identity = certificate(bytes,root);
    if (identity.atelier !== "ws-"+id || identity.tenant !== fingerprint) throw Error("identity");
  };
  if (signed !== undefined) {
    if (!/^[A-Za-z0-9+/]{1,240}={0,2}$/.test(signed)) throw Error("encoding");
    const bytes = Buffer.from(signed,"base64");
    check(bytes);
    if(!(await exists(cert)))await once(cert,bytes);
    if(!(await readFile(cert)).equals(bytes))throw Error("already enrolled");
  }
  const issued = await stat(cert).then(()=>true,(e:NodeJS.ErrnoException)=>{if(e.code!=="ENOENT") throw e;return false;});
  if (issued) check(await readFile(cert));
  return {atelier:"ws-"+id, fingerprint, publicPem:publicKey.export({format:"pem",type:"spki"}).toString(),issued};
}
