import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import tenantCopy from "../desktop/ops/tenant-copy.mjs";

async function writeFixtureAssets(original, copy) {
  for (const asset of copy.fixed) {
    const file = join(original, asset);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "synthetic required asset");
  }
}

it("round-trips an authenticated tenant backup without a generated PDF or archive scan cursor", async () => {
  const root = await mkdtemp(join(tmpdir(), "atelier-archive-backup-"));
  const original = join(root, "source");
  const restored = join(root, "restored");
  const archive = join(root, "test.hkb");
  const password = randomBytes(32);
  const copy = tenantCopy("synthetic-backup", 1);
  try {
    await writeFixtureAssets(original, copy);
    const inventory = copy.inventory(original);
    expect(inventory.map(([name]) => name)).toEqual(copy.fixed);
    copy.pack(original, archive, password, inventory);
    expect(copy.unpack(archive, password, restored)).toEqual(inventory);
    expect(copy.inventory(restored)).toEqual(inventory);
    await expect(readFile(join(restored, copy.archive, "scan.json"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(copy.sum(archive)).toMatch(/^[a-f0-9]{64}$/);
    expect(() => copy.unpack(archive, randomBytes(32))).toThrow();
  } finally {
    password.fill(0);
    await rm(root, { force: true, recursive: true });
  }
}, 20_000);

it("restores a previously catalogued PDF without relying on a generated scan cursor", async () => {
  const root = await mkdtemp(join(tmpdir(), "atelier-legacy-backup-"));
  const original = join(root, "source");
  const restored = join(root, "restored");
  const archive = join(root, "test.hkb");
  const password = randomBytes(32);
  const copy = tenantCopy("synthetic-backup", 1);
  try {
    await writeFixtureAssets(original, copy);
    const pdf = Buffer.from("%PDF-1.7 synthetic legacy archive fixture");
    const sha256 = createHash("sha256").update(pdf).digest("hex");
    await mkdir(join(original, copy.archive), { recursive: true });
    await writeFile(join(original, copy.archive, sha256 + ".pdf"), pdf);
    await writeFile(join(original, copy.archive, "issued.json"), JSON.stringify([
      { atelier: "ws-synthetic-backup", kind: "official", sha256 },
    ]));
    const inventory = copy.inventory(original);
    copy.pack(original, archive, password, inventory);
    expect(copy.unpack(archive, password, restored)).toEqual(inventory);
    expect(await readFile(join(restored, copy.archive, sha256 + ".pdf"))).toEqual(pdf);
  } finally {
    password.fill(0);
    await rm(root, { force: true, recursive: true });
  }
}, 20_000);
