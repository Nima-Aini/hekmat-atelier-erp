import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink, truncate, link } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { inspectArchive } from "../desktop/archive-inventory.mjs";
import { readArchiveScan } from "../desktop/archive-scan.mjs";

const tenant = "ws-synthetic";
const hash = "a".repeat(64);
const missing = "b".repeat(64);
const id = "b8e3c2d7-7f6d-485c-a939-16a99bb32fd5";
const record = { atelier: tenant, id, serial: "0123", revision: "c".repeat(64), kind: "official" };
let root, directory;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hekmat-inventory-"));
  directory = join(root, tenant);
  await mkdir(directory);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("reports archive coverage without modifying or returning document contents", async () => {
  const manifest = JSON.stringify([
    { ...record, sha256: hash },
    { ...record, sha256: missing },
    { ...record, atelier: "ws-other", sha256: "d".repeat(64) },
  ]);
  const original = "synthetic original with unproven provenance";
  await Promise.all([
    writeFile(join(directory, "issued.json"), manifest),
    writeFile(join(directory, hash + ".pdf"), "synthetic generated PDF"),
    writeFile(join(directory, "original.PDF"), original),
    writeFile(join(directory, "scan.json"), "null"),
    symlink(join(root, "unreadable.pdf"), join(directory, "external.pdf")),
  ]);
  const entries = (await readdir(directory)).sort();
  const result = await inspectArchive(root, tenant);
  expect(result).toMatchObject({
    files: 4, pdfs: 2, indexedOfficialPdfs: 1, missingIndexedPdfs: 1,
    unclassifiedPdfs: 1, invalidManifestEntries: 1, skippedNonRegularEntries: 1,
    manifest: "present",
    bytes: Buffer.byteLength(manifest + "synthetic generated PDF" + original + "null"),
  });
  expect(result.allocatedBytes).toBeGreaterThanOrEqual(0);
  expect(JSON.stringify(result)).not.toContain(id);
  expect(JSON.stringify(result)).not.toContain("original.PDF");
  expect((await readdir(directory)).sort()).toEqual(entries);
  expect(await readFile(join(directory, "issued.json"), "utf8")).toBe(manifest);
  expect(await readFile(join(directory, "original.PDF"), "utf8")).toBe(original);
});

it("reports an absent manifest, and rejects unsafe paths or manifest files", async () => {
  expect(await inspectArchive(root, tenant)).toMatchObject({ manifest: "missing", pdfs: 0 });
  await expect(inspectArchive(root, "../other")).rejects.toThrow("valid tenant");
  await symlink(directory, join(root, "ws-linked"));
  await expect(inspectArchive(root, "ws-linked")).rejects.toThrow("symlinks");
  const target = join(root, "outside.json");
  await writeFile(target, "[]");
  await symlink(target, join(directory, "issued.json"));
  await expect(inspectArchive(root, tenant)).rejects.toThrow();
});

it("reports the scan marker shape without exposing its cursor or following links", async () => {
  const marker = join(directory, "scan.json");
  expect(readArchiveScan(directory)).toEqual({ state: "missing" });
  await writeFile(marker, "null");
  expect(readArchiveScan(directory)).toEqual({ state: "cycle_completed", cursor: null });
  await writeFile(marker, JSON.stringify(id));
  expect(readArchiveScan(directory)).toEqual({ state: "in_progress", cursor: id });
  const result = await inspectArchive(root, tenant);
  expect(result.scan).toBe("in_progress");
  expect(JSON.stringify(result)).not.toContain(id);
  for (const invalid of ["", "false", "{}", '"invalid"', " ".repeat(201)]) {
    await writeFile(marker, invalid);
    expect(readArchiveScan(directory)).toEqual({ state: "invalid" });
  }
  await writeFile(marker, "null");
  const outside = join(root, "hardlink.json");
  await link(marker, outside);
  expect(readArchiveScan(directory)).toEqual({ state: "invalid" });
  await rm(marker);
  await symlink(outside, marker);
  expect(readArchiveScan(directory)).toEqual({ state: "invalid" });
});

it("bounds the size of the manifest", async () => {
  await writeFile(join(directory, "issued.json"), Buffer.alloc(512 * 1024 + 1));
  await expect(inspectArchive(root, tenant)).rejects.toThrow("Invalid archive manifest");
});

it("verifies indexed file content with a bounded read and leaves originals untouched", async () => {
  const content = Buffer.from("%PDF-1.7 synthetic archive bytes");
  const digest = createHash("sha256").update(content).digest("hex");
  const changed = Buffer.from("%PDF-1.7 different synthetic bytes");
  const oversized = join(directory, missing + ".pdf");
  const original = join(directory, "signed-original.pdf");
  await Promise.all([
    writeFile(join(directory, "issued.json"), JSON.stringify(
      [digest, hash, missing].map(sha256 => ({ ...record, sha256 })),
    )),
    writeFile(join(directory, digest + ".pdf"), content),
    writeFile(join(directory, hash + ".pdf"), changed),
    writeFile(oversized, ""),
    writeFile(original, "original test bytes"),
  ]);
  await truncate(oversized, 8 * 1024 * 1024 + 1);
  expect(await inspectArchive(root, tenant)).not.toHaveProperty("integrity");
  const report = await inspectArchive(root, tenant, { verifyDigests: true });
  expect(report).toMatchObject({
    indexedOfficialPdfs: 3,
    unclassifiedPdfs: 1,
    integrity: { verified: 1, mismatch: 1, deferred: 1, unstable: 0, bytesRead: content.length + changed.length },
  });
  expect(JSON.stringify(report)).not.toContain(digest);
  expect(await readFile(original, "utf8")).toBe("original test bytes");
  expect(await readFile(join(directory, hash + ".pdf"))).toEqual(changed);
});

it("defers files after the total verification budget is consumed", async () => {
  const entries = Array.from({ length: 9 }, (_, i) => ({
    ...record, sha256: (i + 1).toString(16).padStart(64, "0"),
  }));
  for (const { sha256 } of entries) {
    const file = join(directory, sha256 + ".pdf");
    await writeFile(file, "");
    await truncate(file, 8 * 1024 * 1024);
  }
  await writeFile(join(directory, "issued.json"), JSON.stringify(entries));
  const { integrity } = await inspectArchive(root, tenant, { verifyDigests: true });
  expect(integrity).toEqual({ verified: 0, mismatch: 8, deferred: 1, unstable: 0, bytesRead: 64 * 1024 * 1024 });
});
