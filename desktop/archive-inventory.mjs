import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readArchiveScan } from "./archive-scan.mjs";

const manifestName = "issued.json";
const manifestLimit = 512 * 1024;
const digestPattern = /^[a-f0-9]{64}$/;
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const generatedPdfLimit = 8 * 1024 * 1024;
const verificationBudget = 64 * 1024 * 1024;

async function readManifest(directory) {
  const file = await open(join(directory, manifestName),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const meta = await file.stat();
    if (!meta.isFile() || meta.size > manifestLimit) throw new Error("Invalid archive manifest");
    const buffer = Buffer.alloc(manifestLimit + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > manifestLimit) throw new Error("Archive manifest exceeds its limit");
    const entries = JSON.parse(buffer.toString("utf8", 0, length));
    if (!Array.isArray(entries) || entries.length > 2000) throw new Error("Invalid archive manifest");
    return entries;
  } finally {
    await file.close();
  }
}

async function checkPdfDigest(path, expected, listed, remaining) {
  if (listed.size > generatedPdfLimit || listed.size > remaining) return { result: "deferred", bytes: 0 };
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.ino !== listed.ino || before.dev !== listed.dev ||
      before.size !== listed.size || before.mtimeMs !== listed.mtimeMs || before.ctimeMs !== listed.ctimeMs) {
      return { result: "unstable", bytes: 0 };
    }
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let bytes = 0;
    while (bytes < before.size) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, before.size - bytes), bytes);
      if (!bytesRead) return { result: "unstable", bytes };
      bytes += bytesRead;
      hash.update(buffer.subarray(0, bytesRead));
    }
    const after = await file.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
      return { result: "unstable", bytes };
    }
    return { result: hash.digest("hex") === expected ? "verified" : "mismatch", bytes };
  } finally {
    await file.close();
  }
}

// Trusted operator input only. Never return names, contract IDs or document content.
export async function inspectArchive(root, tenant, { verifyDigests = false, assessSources } = {}) {
  if (!isAbsolute(root) || !/^(?:legacy|ws-[a-z0-9]+(?:-[a-z0-9]+)*)$/.test(tenant)) {
    throw new Error("An absolute archive root and valid tenant are required");
  }
  const directory = resolve(root, tenant);
  if (await realpath(directory) !== directory) throw new Error("Archive directory must not use symlinks");
  const report = {
    files: 0, bytes: 0, allocatedBytes: 0, pdfs: 0, indexedOfficialPdfs: 0,
    unclassifiedPdfs: 0, missingIndexedPdfs: 0, invalidManifestEntries: 0,
    skippedNonRegularEntries: 0, manifest: "missing", scan: readArchiveScan(directory).state,
  };
  const indexed = new Set();
  const references = [];
  const integrity = { verified: 0, mismatch: 0, deferred: 0, unstable: 0, bytesRead: 0 };
  try {
    const entries = await readManifest(directory);
    report.manifest = "present";
    for (const entry of entries) {
      if (entry?.atelier !== tenant || !digestPattern.test(entry.sha256 ?? "") ||
        !idPattern.test(entry.id ?? "") || !["official", "invoice", "report"].includes(entry.kind)) {
        report.invalidManifestEntries++;
        continue;
      }
      if (entry.kind === "official") {
        if (!digestPattern.test(entry.revision ?? "") || !/^\d{4}$/.test(entry.serial ?? "")) {
          report.invalidManifestEntries++;
          continue;
        }
        indexed.add(entry.sha256 + ".pdf");
        if (assessSources) references.push({ id: entry.id, serial: entry.serial, revision: entry.revision });
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  for await (const entry of await opendir(directory)) {
    const file = join(directory, entry.name);
    const meta = await lstat(file);
    if (!meta.isFile()) {
      report.skippedNonRegularEntries++;
      continue;
    }
    report.files++;
    report.bytes += meta.size;
    report.allocatedBytes += meta.blocks * 512;
    if (!/\.pdf$/i.test(entry.name)) continue;
    report.pdfs++;
    if (!indexed.delete(entry.name)) {
      report.unclassifiedPdfs++;
      continue;
    }
    report.indexedOfficialPdfs++;
    if (verifyDigests) {
      const checked = await checkPdfDigest(file, entry.name.slice(0, 64), meta, verificationBudget - integrity.bytesRead);
      integrity[checked.result]++;
      integrity.bytesRead += checked.bytes;
    }
  }
  report.missingIndexedPdfs = indexed.size;
  return {
    ...report,
    ...(verifyDigests ? { integrity } : {}),
    ...(assessSources ? { sources: await assessSources(tenant, references) } : {}),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [root, tenant, ...options] = process.argv.slice(2);
    if (!root || !tenant || options.length > 2 || options.some(option => !["--verify-digests", "--verify-sources"].includes(option))) {
      throw new Error("Expected archive root, tenant and optional --verify-digests or --verify-sources");
    }
    const assessSources = options.includes("--verify-sources")
      ? (await import("./archive-source-inventory.ts")).assessBoundArchiveSources
      : undefined;
    console.log(JSON.stringify(await inspectArchive(root, tenant, { verifyDigests: options.includes("--verify-digests"), assessSources })));
  } catch {
    console.error("Could not read the archive inventory. Check the directory and manifest.");
    process.exitCode = 1;
  }
}
