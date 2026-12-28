import { constants } from "node:fs";
import { open, readFile, lstat } from "node:fs/promises";
import { fresh, matches, proofDir, type Binding } from "./offlineProof.mjs";

export const grantPath = (slot:number) => "/var/lib/hekmat-atelier-live/slots/"+slot+"/offline-access.json";

async function record(path:string, uid:number, mode:number) {
  const fd=await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s=await fd.stat();
    if(!s.isFile() || s.uid!==uid || (s.mode&0o777)!==mode || s.size>2048 || s.nlink!==1)
      throw Error("offline metadata");
    return {value:JSON.parse(await fd.readFile("utf8")),mtime:s.mtimeMs};
  } finally { await fd.close(); }
}

export async function accessState(b:Binding, operator:number) {
  if(!matches(b,b) || !(operator>0)) return "off";
  try {
    if(!matches((await record(grantPath(b.slot),operator,0o640)).value,b))return "off";
  } catch { return "off"; }
  try {
    try { await lstat("/etc/hekmat/managers.disabled"); return "blocked"; }
    catch(e) { if((e as NodeJS.ErrnoException).code!=="ENOENT")return "blocked"; }
    const proof=await record(proofDir+"/"+b.id+"-"+b.fingerprint,0,0o644);
    const boot=(await readFile("/proc/sys/kernel/random/boot_id","utf8")).trim();
    if(fresh(proof.value,b,boot,proof.mtime,Date.now()))return "ready";
  } catch { /* Missing or untrusted proof fails closed. */ }
  return "backup";
}
