import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import tenantCopy from "../desktop/ops/tenant-copy.mjs";
import { inspectIssuedContractSources, inspectSources } from "../desktop/archive-source-inventory";
import { renderOfflineOfficialContract } from "../src/lib/officialContractPrint";
import { fresh } from "../src/lib/offlineProof.mjs";

it("reconstructs a historical contract from independently restored data and protected assets without PDF or scan cursor", async () => {
  const root = await mkdtemp(join(tmpdir(), "atelier-structured-recovery-"));
  const source = new PGlite();
  const copy = tenantCopy("synthetic-render", 1);
  const assets = join(root, "assets");
  const bundle = join(root, "protected.hkb");
  const restoredAssets = join(root, "protected-restored");
  const password = randomBytes(32);
  const id = randomUUID();
  const serial = "0137";
  const original = {
    templateVersion: "fardis-v1",
    studioName: "آتلیه آزمایشی",
    customerName: "نام ساختگی تاریخی",
    contractDate: "۱۴۰۵/۰۹/۱۲",
  };
  const updated = { ...original, customerName: "نام ساختگی جاری" };
  const page = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRlmAAAAASUVORK5CYII=";
  const digest = value => createHash("sha256").update(value).digest("hex");
  let restored;
  try {
    await source.exec(`
      CREATE TABLE studio_contracts (id uuid PRIMARY KEY, official_serial text, official_snapshot jsonb, status text);
      CREATE TABLE audit_logs (entity_type text, entity_id uuid, action text, details jsonb);
      CREATE TABLE atelier_official_templates (id text PRIMARY KEY, first_page text, second_page text);
    `);
    await source.query("INSERT INTO studio_contracts VALUES ($1, $2, $3::jsonb, 'completed')", [id, serial, JSON.stringify(updated)]);
    await source.query(`
      INSERT INTO audit_logs VALUES ('studio_contract', $1, 'ATELIER_OFFICIAL_PRESENTATION_CORRECTED', $2::jsonb)
    `, [id, JSON.stringify({ schema: "atelier-official-revision-v1", serial, previousSnapshot: original, nextSnapshot: updated })]);
    await source.query("INSERT INTO atelier_official_templates VALUES ('fardis-v1', $1, $1)", [page]);
    const revision = (await source.query(
      "SELECT encode(sha256(convert_to(($1::jsonb)::text, 'UTF8')), 'hex') AS revision", [JSON.stringify(original)],
    )).rows[0].revision;

    await mkdir(assets);
    for (const [index, path] of copy.fixed.entries()) {
      const file = join(assets, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, `synthetic protected asset ${index}`);
    }
    const snapshot = await source.dumpDataDir("gzip");
    const inventory = copy.inventory(assets);
    copy.pack(assets, bundle, password, inventory);
    expect(copy.unpack(bundle, password, restoredAssets)).toEqual(inventory);
    expect(copy.inventory(restoredAssets).map(([name]) => name)).toEqual(copy.fixed);
    await expect(readdir(join(restoredAssets, copy.archive))).rejects.toMatchObject({ code: "ENOENT" });

    restored = new PGlite({ loadDataDir: snapshot });
    const hasApprovedTemplate = async version => {
      const { rows } = await restored.query("SELECT first_page, second_page FROM atelier_official_templates WHERE id=$1", [version]);
      return rows.length === 1 && [rows[0].first_page, rows[0].second_page]
        .every(value => digest(Buffer.from(value, "base64")) === digest(Buffer.from(page, "base64")));
    };
    const matches = await inspectSources(restored, [{ id, serial, revision }], hasApprovedTemplate);
    expect(await inspectIssuedContractSources(restored, hasApprovedTemplate)).toEqual({
      issued: 1, missingSerial: 0, missingSnapshot: 0, invalidSnapshot: 0, missingTemplate: 0, matchingSources: 1,
    });
    expect(matches).toEqual({ references: 1, missingContracts: 0, missingSnapshots: 0, missingTemplates: 0, matchingSources: 1 });
    const [file] = (await restored.query(`
      SELECT a.details->'previousSnapshot' AS values, a.details->>'serial' AS serial, t.first_page, t.second_page
      FROM audit_logs a JOIN atelier_official_templates t ON t.id = a.details->'previousSnapshot'->>'templateVersion'
      WHERE a.entity_id = $1 AND a.action = 'ATELIER_OFFICIAL_PRESENTATION_CORRECTED'
    `, [id])).rows;
    const print = renderOfflineOfficialContract(file.values, file.serial, [file.first_page, file.second_page]);
    expect(print).toBe(renderOfflineOfficialContract(original, serial, [page, page]));
    expect(print).toContain("نام ساختگی تاریخی");
    expect(print).not.toContain("نام ساختگی جاری");
    expect(print.match(/class="paper"/g)).toHaveLength(2);
    expect(print).toContain("connect-src 'none'");

    // Model the receipt only after both restores and document reproduction have succeeded.
    const binding = { id: "synthetic-render", slot: 1, generation: "a".repeat(32), fingerprint: digest(await readFile(join(restoredAssets, copy.fixed[0]))) };
    const boot = randomUUID();
    const verifiedAt = Date.now();
    const receipt = { ...binding, boot, verifiedAt, sha256: copy.sum(bundle) };
    expect(fresh(receipt, binding, boot, verifiedAt, verifiedAt)).toBe(true);
    expect(fresh(receipt, { ...binding, id: "synthetic-other" }, boot, verifiedAt, verifiedAt)).toBe(false);
  } finally {
    password.fill(0);
    await Promise.all([source.close(), restored?.close()]);
    await rm(root, { force: true, recursive: true });
  }
}, 60_000);
