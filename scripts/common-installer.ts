import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { join } from "node:path";

export const releaseDir = "/opt/hekmat/installers/0.4.0";
export const releaseHash = "3e43f96eabd6c1f8f3b9355e799901e79b28622cef827b00eaceb6f3d731ddd1";
let verified = "";
// Keep only file identity metadata between polls. The download route independently hashes every response.
export async function checkInstaller(
  path = join(releaseDir, "Hekmat-Atelier-Setup-Windows10-11-x64.exe"),
  digest = releaseHash, uid = 0
) {
  if (await realpath(path) !== path) throw Error("installer path");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat({bigint:true});
    if (!stat.isFile() || Number(stat.uid) !== uid || Number(stat.mode) & 0o022 ||
        !stat.size || Number(stat.size) > 256 * 1024 * 1024) throw Error("installer metadata");
    const id = [digest, stat.dev, stat.ino, stat.ctimeNs, stat.size].join(":");
    if (verified === id) return;
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({autoClose:false})) hash.update(chunk);
    if (hash.digest("hex") !== digest || (await file.stat({bigint:true})).ctimeNs !== stat.ctimeNs)
      throw Error("installer integrity");
    verified = id;
  } finally { await file.close(); }
}
