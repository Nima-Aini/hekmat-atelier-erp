// Run only on the owner's offline signing host. The tenant sends only verify.pem.
import { readFile, writeFile, stat } from "node:fs/promises";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { certificate, spki } from "../src/lib/offlineTrust.ts";
import { digest } from "../src/lib/offlinePackage.ts";
const [root, atelier, pem, pin, output] = process.argv.slice(2);
if (process.env.CI || !output || (await stat(root)).mode & 0o077)
  throw Error("Check owner-only root permissions and arguments");
const signer = createPrivateKey(await readFile(root));
const key = spki(createPublicKey(await readFile(pem)));
if (
  digest(key) !== pin ||
  pin === "6dab5520d81e909d33ee17034b3ec56ea29107e6d4d46e39b30c9e6eff5ee604"
)
  throw Error("Confirm independent tenant fingerprint");
const body = Buffer.concat([Buffer.from("HEKROOT1" + atelier), key]);
const cert = Buffer.concat([body, sign(null, body, signer)]);
certificate(cert, createPublicKey(signer));
await writeFile(output, cert, { flag: "wx", flush: true });
