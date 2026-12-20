import { generateKeyPairSync, createPublicKey, createPrivateKey } from "node:crypto";
import { readFile, mkdir, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { certificate, spki } from "../src/lib/offlineTrust";
import { digest } from "../src/lib/offlinePackage";
import { liveWorkspaceId } from "../src/lib/atelierLiveProvision";

export async function enrollment(state: string, id: string, rootFile: string, signed?: string) {
  if (!liveWorkspaceId(id)) throw Error("workspace");
  const dir = join(state, "instances", id, "offline");
  const root = createPublicKey(await readFile(rootFile));
  const key = join(dir, "sign.pem"), cert = join(dir, "tenant.cert");
  try {
    await mkdir(dir, {mode:0o700});
    const pair = generateKeyPairSync("ed25519");
    await writeFile(key, pair.privateKey.export({format:"pem",type:"pkcs8"}), {flag:"wx",mode:0o600,flush:true});
  } catch(e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  const publicKey = createPublicKey(createPrivateKey(await readFile(key)));
  const fingerprint = digest(spki(publicKey));
  const check = (bytes: Buffer) => {
    const identity = certificate(bytes,root);
    if (identity.atelier !== "ws-"+id || identity.tenant !== fingerprint) throw Error("identity");
  };
  if (signed !== undefined) {
    if (!/^[A-Za-z0-9+/]{1,240}={0,2}$/.test(signed)) throw Error("encoding");
    const bytes = Buffer.from(signed,"base64");
    check(bytes);
    try { await writeFile(cert,bytes,{flag:"wx",mode:0o600,flush:true}); }
    catch(e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST" || !(await readFile(cert)).equals(bytes)) throw e; }
  }
  const issued = await stat(cert).then(()=>true,(e:NodeJS.ErrnoException)=>{if(e.code!=="ENOENT") throw e;return false;});
  if (issued) check(await readFile(cert));
  return {atelier:"ws-"+id, fingerprint, publicPem:publicKey.export({format:"pem",type:"spki"}).toString(),issued};
}
