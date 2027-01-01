// Root-only deploy step. Never source legacy.env or pass its contents as arguments.
import { constants, openSync, fstatSync, readFileSync, closeSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

export function selectKey(source) {
  const lines = source.split(/\r?\n/).filter(line => /^\s*GEMINI_API_KEY\s*=/.test(line));
  const match = lines.length === 1 && /^\s*GEMINI_API_KEY\s*=\s*(["']?)([A-Za-z0-9._-]{16,256})\1\s*$/.exec(lines[0]);
  if (!match) throw Error("Missing, ambiguous or invalid Gemini configuration");
  return match[2];
}

export function selectFixtureKey(source) {
  if (!/^LEGACY_ONLY_CANARY=isolated\r?$/m.test(source)) throw Error("Disposable credential fixture required");
  return selectKey(source);
}

export function configuredKey(fixtureOnly = false) {
  const fd = openSync("/etc/hekmat-atelier-live/legacy.env", constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.uid !== 0 || (s.mode & 0o777) !== 0o600 || s.nlink !== 1 || s.size > 1048576) throw Error("Unsafe legacy configuration");
    const source = readFileSync(fd, "utf8");
    return fixtureOnly ? selectFixtureKey(source) : selectKey(source);
  } finally { closeSync(fd); }
}

export function installKey(key, target, uid = typeof process.getuid === "function" ? process.getuid() : -1) {
  if (uid !== 0 || !/^[A-Za-z0-9._-]{16,256}$/.test(key)) throw Error("Unsafe Gemini credential");
  const tmp = target + "." + randomUUID();
  try {
    writeFileSync(tmp, key, { flag: "wx", mode: 0o600, flush: true });
    renameSync(tmp, target);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* No staging file */ }
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = "/etc/hekmat-atelier-live/runtime-gemini";
  const tmp = target + "." + randomUUID();
  try {
    if (process.getuid() !== 0) throw Error();
    const key = configuredKey();
    installKey(key, target);
  } catch {
    try { unlinkSync(tmp); } catch { /* No staging file */ }
    console.error("Atelier Gemini credential installation failed. Check protected configuration.");
    process.exitCode = 1;
  }
}
