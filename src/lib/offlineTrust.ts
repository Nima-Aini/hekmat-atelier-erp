import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { digest, InvalidPackage, maxSize, unseal } from "./offlinePackage";

// Fixed-size Ed25519 SPKI and signature. Tenant name is authenticated before
// any password derivation. No package can supply the platform trust anchor.
const magic = Buffer.from("HEKROOT1");
export function spki(key: KeyObject) {
  if (key.type !== "public" || key.asymmetricKeyType !== "ed25519")
    throw new InvalidPackage("کلید تأیید نامعتبر است.");
  return key.export({ type: "spki", format: "der" });
}
export function certificate(cert: Buffer, root: KeyObject) {
  const end = cert.length - 108;
  if (
    end < 10 ||
    end > 51 ||
    !cert.subarray(0, 8).equals(magic) ||
    !verify(null, cert.subarray(0, -64), root, cert.subarray(-64))
  )
    throw new InvalidPackage("گواهی آتلیه معتبر نیست.");
  const atelier = cert.subarray(8, end).toString("utf8");
  const key = createPublicKey({
    key: cert.subarray(end, -64),
    format: "der",
    type: "spki",
  });
  if (
    !/^[a-z][a-z0-9-]{1,42}$/.test(atelier) ||
    !spki(key).equals(cert.subarray(end, -64)) ||
    spki(key).equals(spki(root))
  )
    throw new InvalidPackage("شناسه یا کلید آتلیه معتبر نیست.");
  return { atelier, key, tenant: digest(spki(key)) };
}
export function wrap(cert: Buffer, payload: Buffer) {
  return Buffer.concat([Buffer.from([cert.length]), cert, payload]);
}
export async function enrolled(
  file: Buffer,
  password: string,
  root: KeyObject,
) {
  if (file.length > maxSize + 160)
    throw new InvalidPackage("حجم بسته زیاد است.");
  const end = file[0] + 1;
  const { atelier, key, tenant } = certificate(file.subarray(1, end), root);
  const snapshot = await unseal(file.subarray(end), password, key);
  if (snapshot.atelier !== atelier || !snapshot.access)
    throw new InvalidPackage("گواهی با بسته سازگار نیست.");
  return { snapshot, tenant };
}
