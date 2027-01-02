import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { resolve } from "node:path";

const limit = 200;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function readArchiveScan(directory) {
  const path = resolve(directory, "scan.json");
  let fd;
  try {
    const entry = lstatSync(path);
    if (!entry.isFile() || entry.nlink !== 1 || realpathSync(path) !== path) return { state: "invalid" };
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || before.size === 0 || before.size > limit || before.dev !== entry.dev || before.ino !== entry.ino) {
      return { state: "invalid" };
    }
    const buffer = Buffer.alloc(limit + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const read = readSync(fd, buffer, bytes, buffer.length - bytes, bytes);
      if (!read) break;
      bytes += read;
    }
    const after = fstatSync(fd);
    if (bytes !== before.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || after.size !== before.size) {
      return { state: "invalid" };
    }
    const cursor = JSON.parse(buffer.toString("utf8", 0, bytes));
    if (cursor === null) return { state: "cycle_completed", cursor: null };
    if (typeof cursor === "string" && uuid.test(cursor)) return { state: "in_progress", cursor };
    return { state: "invalid" };
  } catch (problem) {
    return { state: fd === undefined && problem.code === "ENOENT" ? "missing" : "invalid" };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
