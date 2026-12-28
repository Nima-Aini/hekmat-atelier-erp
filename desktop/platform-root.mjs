import { createPublicKey } from "node:crypto";
import { certificate, enrolled, spki } from "../src/lib/offlineTrust.ts";
import { digest } from "../src/lib/offlinePackage.ts";

const current = "5014e08420aa7d5159c736fc4648ea67d88c4fd397bdc34f5ff78b945cf2dde2";
const previous = "830f6682a9f903e67cebe8b6b85b0e6b3ef6e8c2ab4c6b3205256c67dfce1a04";
const legacy = "9dfcc572eab0adfabe934cc4755533170b15a5dbc041ebc46b0ee6e12cc9573e";
function key(encoded, pin) {
  const pub = createPublicKey({type:"spki", format:"der", key:Buffer.from(encoded,"base64")});
  if(digest(spki(pub)) !== pin) throw Error("Invalid packaged trust anchor");
  return pub;
}
export const platformRoot = () => key("MCowBQYDK2VwAyEAVmsBnvgqeyQ6G0s9ZwVTJis9f65jvhcZH6TFTwt4MvI=",current);
export const compatibleLegacy = (active, signer, tenant) =>
  active === current && signer === previous && tenant === legacy;

export async function openPlatformPackage(raw, password, root) {
  const cert = raw.subarray(1,1+raw[0]);
  // Only the pre-rotation legacy identity can use its historical certificate.
  if (digest(spki(root))===current && cert.subarray(8,-108).toString()==="legacy") {
    try { certificate(cert,root); }
    catch {
      const old=key("MCowBQYDK2VwAyEAGKsvHBihj8HJ3JEcGV4AAepEjJQFYssGljj9AnUax5I=",previous);
      if(certificate(cert,old).tenant===legacy) return enrolled(raw,password,old);
    }
  }
  return enrolled(raw,password,root);
}
