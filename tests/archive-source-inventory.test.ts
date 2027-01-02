import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { PoolClient } from "pg";
import { expect, it, vi } from "vitest";
import { assessBoundArchiveSources, inspectIssuedContractSources, inspectSources } from "../desktop/archive-source-inventory";

it("matches archived current and historical snapshots by their database digest and serial", async () => {
  const db = new PGlite();
  const [id, other, absent] = [randomUUID(), randomUUID(), randomUUID()];
  const snapshot = (label: string, version: string) => ({ label, templateVersion: version });
  const current = snapshot("نسخهٔ جاری", "fardis-v1");
  const previous = snapshot("نسخهٔ قبلی", "fardis-v1");
  const missingTemplate = snapshot("قالب مفقود", "fardis-synthetic-legacy");
  const foreign = snapshot("نسخهٔ قرارداد دیگر", "fardis-v1");
  try {
    await db.exec(`
      CREATE TABLE studio_contracts (id uuid PRIMARY KEY, official_serial text, official_snapshot jsonb);
      CREATE TABLE audit_logs (entity_type text, entity_id uuid, action text, details jsonb);
    `);
    await db.query("INSERT INTO studio_contracts VALUES ($1, '0123', $2::jsonb), ($3, '0456', NULL)",
      [id, JSON.stringify(current), other]);
    const change = (previousSnapshot: object, nextSnapshot: object) => JSON.stringify({
      schema: "atelier-official-revision-v1", serial: "0123", previousSnapshot, nextSnapshot,
    });
    await db.query(`
      INSERT INTO audit_logs VALUES
        ('studio_contract', $1, 'ATELIER_OFFICIAL_PRESENTATION_CORRECTED', $2::jsonb),
        ('studio_contract', $3, 'ATELIER_OFFICIAL_PRESENTATION_CORRECTED', $4::jsonb)
    `, [id, change(previous, missingTemplate), other, change(foreign, foreign)]);
    const digest = async (value: object) => (await db.query<{ digest: string }>(
      "SELECT encode(sha256(convert_to(($1::jsonb)::text, 'UTF8')), 'hex') AS digest", [JSON.stringify(value)],
    )).rows[0].digest;
    const [currentHash, previousHash, templateHash, foreignHash] = await Promise.all(
      [current, previous, missingTemplate, foreign].map(digest),
    );
    const template = vi.fn(async version => version === "fardis-v1");
    const result = await inspectSources(db as unknown as Pick<PoolClient, "query">, [
      { id, serial: "0123", revision: currentHash },
      { id, serial: "0123", revision: previousHash },
      { id, serial: "0123", revision: templateHash },
      { id, serial: "0123", revision: foreignHash },
      { id, serial: "0124", revision: currentHash },
      { id: absent, serial: "0123", revision: currentHash },
    ], template);
    expect(result).toEqual({ references: 6, matchingSources: 2, missingSnapshots: 2, missingTemplates: 1, missingContracts: 1 });
    expect(template.mock.calls.flat().sort()).toEqual(["fardis-synthetic-legacy", "fardis-v1"]);
    expect(JSON.stringify(result)).not.toContain(id);
  } finally {
    await db.close();
  }
}, 30_000);

it("reports issued contracts whose live structured sources cannot reproduce an official document", async () => {
  const db = new PGlite();
  try {
    await db.exec("CREATE TABLE studio_contracts (status text, official_serial text, official_snapshot jsonb)");
    for (const [status, serial, snapshot] of [
      ["signed", "0001", { templateVersion: "fardis-v1", customerName: "آزمایشی" }],
      ["in_progress", "0002", { templateVersion: "fardis-v1" }],
      ["completed", "0003", { templateVersion: "fardis-synthetic-legacy" }],
      ["completed", null, { templateVersion: "fardis-v1" }],
      ["signed", "0005", null],
      ["in_progress", "bad", { templateVersion: "fardis-v1" }],
      ["completed", "0007", { templateVersion: "fardis-v1", totalNumber: 123 }],
      ["completed", "0008", []],
      ["completed", "0010", Object.fromEntries(Array.from({ length: 20 }, (_, i) => ["field" + i, "x".repeat(8192)]))],
      ["cancelled", "0009", { templateVersion: "fardis-v1" }],
      ["draft", null, null],
    ]) {
      await db.query("INSERT INTO studio_contracts VALUES ($1,$2,$3::jsonb)", [status, serial, snapshot === null ? null : JSON.stringify(snapshot)]);
    }
    const template = vi.fn(async version => version === "fardis-v1");
    const result = await inspectIssuedContractSources(db as unknown as Pick<PoolClient, "query">, template);
    expect(result).toEqual({ issued: 9, missingSerial: 1, missingSnapshot: 1, invalidSnapshot: 4, missingTemplate: 1, matchingSources: 2 });
    expect(template.mock.calls.flat().sort()).toEqual(["fardis-synthetic-legacy", "fardis-v1"]);
    expect(JSON.stringify(result)).not.toContain("آزمایشی");
  } finally {
    await db.close();
  }
}, 30_000);

it("only runs the operational assessment against an explicitly bound PostgreSQL atelier", async () => {
  const original = process.env.PLATFORM_CONTROL_ONLY;
  process.env.PLATFORM_CONTROL_ONLY = "true";
  try {
    await expect(assessBoundArchiveSources("ws-synthetic", [])).rejects.toThrow("isolated PostgreSQL atelier");
  } finally {
    if (original === undefined) delete process.env.PLATFORM_CONTROL_ONLY;
    else process.env.PLATFORM_CONTROL_ONLY = original;
  }
});
