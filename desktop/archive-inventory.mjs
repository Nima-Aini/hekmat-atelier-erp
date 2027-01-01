import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const manifestName = "issued.json";
const manifestLimit = 512 * 1024;
const digestPattern = /^[a-f0-9]{64}$/;
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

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

// Trusted operator input only. Never return names, contract IDs or document content.
export async function inspectArchive(root, tenant) {
  if (!isAbsolute(root) || !/^(?:legacy|ws-[a-z0-9]+(?:-[a-z0-9]+)*)$/.test(tenant)) {
    throw new Error("An absolute archive root and valid tenant are required");
  }
  const directory = resolve(root, tenant);
  if (await realpath(directory) !== directory) throw new Error("Archive directory must not use symlinks");
  const report = {
    files: 0, bytes: 0, allocatedBytes: 0, pdfs: 0, indexedOfficialPdfs: 0,
    unclassifiedPdfs: 0, missingIndexedPdfs: 0, invalidManifestEntries: 0,
    skippedNonRegularEntries: 0, manifest: "missing",
  };
  const indexed = new Set();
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
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  for await (const entry of await opendir(directory)) {
    const meta = await lstat(join(directory, entry.name));
    if (!meta.isFile()) {
      report.skippedNonRegularEntries++;
      continue;
    }
    report.files++;
    report.bytes += meta.size;
    report.allocatedBytes += meta.blocks * 512;
    if (!/\.pdf$/i.test(entry.name)) continue;
    report.pdfs++;
    if (indexed.delete(entry.name)) report.indexedOfficialPdfs++;
    else report.unclassifiedPdfs++;
  }
  report.missingIndexedPdfs = indexed.size;
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [root, tenant, ...extra] = process.argv.slice(2);
    if (!root || !tenant || extra.length) throw new Error("Expected archive root and tenant");
    console.log(JSON.stringify(await inspectArchive(root, tenant)));
  } catch {
    console.error("Could not read the archive inventory. Check the directory and manifest.");
    process.exitCode = 1;
  }
}
