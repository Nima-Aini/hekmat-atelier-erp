// Run once as the website service account on the private tenant host.
import { generateKeyPairSync, createHash } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { resolve, join, dirname, isAbsolute } from "node:path";
const dir = process.argv[2];
if (
  process.platform !== "linux" ||
  process.env.CI ||
  !dir ||
  !isAbsolute(dir) ||
  resolve(dir) !== dir ||
  dir.startsWith(process.cwd() + "/") ||
  (await realpath(dirname(dir))) !== dirname(dir)
)
  throw Error(
    "Use a new private absolute path outside the checkout on the tenant host",
  );
process.umask(0o077);
await mkdir(dir, { mode: 0o700 });
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const save = (name, data) =>
  writeFile(join(dir, name), data, { flag: "wx", mode: 0o600, flush: true });
await save("sign.pem", privateKey.export({ format: "pem", type: "pkcs8" }));
await save("verify.pem", publicKey.export({ format: "pem", type: "spki" }));
console.log(
  "HEKMAT_OFFLINE_FINGERPRINT=" +
    createHash("sha256")
      .update(publicKey.export({ format: "der", type: "spki" }))
      .digest("hex"),
);
