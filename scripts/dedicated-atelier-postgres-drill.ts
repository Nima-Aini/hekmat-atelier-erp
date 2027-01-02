import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { Client } from "pg";
import { readPrivateManifest, type WorkspaceManifest } from "../src/lib/atelierProvisioning";
import { matchesWorkspaceIdentity, WORKSPACE_IDENTITY_SQL } from "../src/lib/workspaceBinding";
import { inspectIssuedContractSources, inspectSources } from "../desktop/archive-source-inventory";
import { renderOfflineOfficialContract } from "../src/lib/officialContractPrint";


const exec = promisify(execFile);
const tools = "/usr/lib/postgresql/16/bin";
const root = process.env.ATELIER_PROVISION_STATE!;

async function workspace(id: string) {
  const manifest = await readPrivateManifest(join(root, id, "provisioned.json"));
  assert.equal(manifest.id, id);
  assert.match(manifest.database, /^hekmat_atelier_drill_(alpha|beta)$/);
  assert.match(manifest.role, /^hekmat_role_drill_(alpha|beta)$/);
  const url = new URL(manifest.databaseUrl);
  assert.equal(url.host, new URL(process.env.ATELIER_PROVISION_OPERATOR_URL!).host);
  assert.equal(url.pathname, "/" + manifest.database);
  assert.equal(url.username, manifest.role);
  const client = new Client({ connectionString: manifest.databaseUrl, connectionTimeoutMillis: 2500 });
  await client.connect();
  return { manifest, client };
}

async function nativeTool(name: "pg_dump" | "pg_restore", args: string[], connection: URL) {
  await exec(join(tools, name), args, {
    env: {
      NODE_ENV: "test", PATH: process.env.PATH,
      PGHOST: connection.hostname, PGPORT: connection.port, PGUSER: connection.username,
      PGPASSWORD: connection.password, PGDATABASE: connection.pathname.slice(1),
    },
    timeout: 30000,
  });
}

async function crossTenantConnection(a: WorkspaceManifest, b: WorkspaceManifest) {
  const connection = new URL(a.databaseUrl);
  connection.pathname = "/" + b.database;
  const foreign = new Client({ connectionString: connection.toString(), connectionTimeoutMillis: 2500 });
  try {
    await assert.rejects(foreign.connect(), { code: "42501" });
  } finally { await foreign.end(); }
}

const syntheticPage = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRlmAAAAASUVORK5CYII=";

async function seedRecoveryDocument(client: Client, workspaceId: string) {
  const prior = { templateVersion: "fardis-v1", customerName: "نسخهٔ تاریخی " + workspaceId, totalNumber: "۱۰۰٬۰۰۰" };
  const current = { ...prior, customerName: "نسخهٔ جاری " + workspaceId, totalNumber: "۱۲۰٬۰۰۰" };
  const serial = "0091";
  const { rows: [contract] } = await client.query<{ id: string }>(`
    WITH customer AS (
      INSERT INTO customers (code, name, mobile) VALUES ('NATIVE-DOC', 'Synthetic', '09000000991') RETURNING id
    ), studio_customer AS (
      INSERT INTO studio_customers (customer_id) SELECT id FROM customer RETURNING id
    ), project AS (
      INSERT INTO studio_projects (project_number, studio_customer_id, title, event_date)
      SELECT 'NATIVE-DOC', id, 'Synthetic', CURRENT_TIMESTAMP FROM studio_customer RETURNING id
    )
    INSERT INTO studio_contracts (contract_number, studio_project_id, status, delivery_commitment_date, approved_at, official_serial, official_snapshot)
    SELECT 'NATIVE-DOC', id, 'completed', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, $1, $2::jsonb FROM project
    RETURNING id
  `, [serial, JSON.stringify(current)]);
  await client.query("INSERT INTO atelier_official_templates (id, first_page, second_page) VALUES ('fardis-v1',$1,$1)", [syntheticPage]);
  await client.query(`
    INSERT INTO audit_logs (entity_type, entity_id, action, details)
    VALUES ('studio_contract', $1, 'ATELIER_OFFICIAL_PRESENTATION_CORRECTED', $2::jsonb)
  `, [contract.id, JSON.stringify({ schema: "atelier-official-revision-v1", serial, previousSnapshot: prior, nextSnapshot: current })]);
  const { rows: [digest] } = await client.query<{ revision: string }>(
    "SELECT encode(sha256(convert_to(($1::jsonb)::text, 'UTF8')), 'hex') AS revision", [JSON.stringify(prior)]);
  return { id: contract.id, serial, revision: digest.revision, prior, current };
}

async function verifyRecoveredDocument(client: Client, fixture: Awaited<ReturnType<typeof seedRecoveryDocument>>) {
  const hasFixtureTemplate = async (version: string) => {
    const { rows: [template] } = await client.query(
      "SELECT first_page, second_page FROM atelier_official_templates WHERE id=$1", [version]);
    return template?.first_page === syntheticPage && template?.second_page === syntheticPage;
  };
  assert.deepEqual(await inspectSources(client, [fixture], hasFixtureTemplate), {
    references: 1, missingContracts: 0, missingSnapshots: 0, missingTemplates: 0, matchingSources: 1,
  });
  assert.deepEqual(await inspectIssuedContractSources(client, hasFixtureTemplate), {
    issued: 1, missingSerial: 0, missingSnapshot: 0, invalidSnapshot: 0, missingTemplate: 0, matchingSources: 1,
  });
  const { rows: [document] } = await client.query(`
    SELECT a.details->'previousSnapshot' AS previous, c.official_snapshot AS current, c.official_serial AS serial,
      t.first_page, t.second_page
    FROM studio_contracts c JOIN audit_logs a ON a.entity_id=c.id AND a.action='ATELIER_OFFICIAL_PRESENTATION_CORRECTED'
    JOIN atelier_official_templates t ON t.id=a.details->'previousSnapshot'->>'templateVersion'
    WHERE c.id=$1
  `, [fixture.id]);
  assert.deepEqual(document.current, fixture.current);
  const html = renderOfflineOfficialContract(document.previous, document.serial, [document.first_page, document.second_page]);
  assert.equal(html, renderOfflineOfficialContract(fixture.prior, fixture.serial, [syntheticPage, syntheticPage]));
  assert.equal(html.match(/class="paper"/g)?.length, 2);
  assert(!html.includes(fixture.current.customerName));
}

async function seedRecoveryConversion(client: Client, workspaceId: string) {
  const reservationId = randomUUID();
  const key = "reservation-conversion:" + reservationId;
  const title = "تبدیل ساختگی " + workspaceId;
  const { rows: [conversion] } = await client.query<{ visit_id: string; invoice_id: string }>(`
    WITH customer AS (
      INSERT INTO customers (code, name, mobile)
      VALUES ('NATIVE-CONVERSION', $3, '09000000992') RETURNING id, name, mobile
    ), invoice AS (
      INSERT INTO invoices (invoice_number, request_key, customer_id)
      SELECT 'NATIVE-CONVERSION', 'atelier-daily_visit:' || $2, id FROM customer RETURNING id, customer_id
    ), visit AS (
      INSERT INTO studio_daily_visits (title, visit_date, customer_name, mobile, customer_id, invoice_id, idempotency_key)
      SELECT $3, CURRENT_TIMESTAMP, customer.name, customer.mobile, customer.id, invoice.id, $2 FROM customer
      JOIN invoice ON invoice.customer_id = customer.id RETURNING id, customer_id, invoice_id
    ), reservation AS (
      INSERT INTO studio_reservations (id, title, reserved_at, customer_name, mobile, customer_id, status, converted_visit_id, completed_at)
      SELECT $1, $3, CURRENT_TIMESTAMP, customer.name, customer.mobile, customer.id, 'converted', visit.id, CURRENT_TIMESTAMP
      FROM customer JOIN visit ON visit.customer_id = customer.id RETURNING id, converted_visit_id
    ), event AS (
      INSERT INTO audit_logs (entity_type, entity_id, action, details)
      SELECT 'studio_reservation', id, 'RESERVATION_CONVERTED_TO_DAILY_VISIT', jsonb_build_object('dailyVisitId', converted_visit_id)
      FROM reservation RETURNING entity_id
    )
    SELECT visit.id AS visit_id, visit.invoice_id FROM visit CROSS JOIN event
  `, [reservationId, key, title]);
  return { reservationId, key, title, visitId: conversion.visit_id, invoiceId: conversion.invoice_id };
}

async function verifyRecoveredConversion(client: Client, fixture: Awaited<ReturnType<typeof seedRecoveryConversion>>) {
  const { rows } = await client.query(`
    SELECT r.status, r.title, v.id AS visit_id, v.idempotency_key, i.id AS invoice_id, i.request_key,
      a.details->>'dailyVisitId' AS audited_visit_id
    FROM studio_reservations r
    JOIN studio_daily_visits v ON v.id = r.converted_visit_id AND v.customer_id = r.customer_id
    JOIN invoices i ON i.id = v.invoice_id AND i.customer_id = v.customer_id
    JOIN audit_logs a ON a.entity_type = 'studio_reservation' AND a.entity_id = r.id
      AND a.action = 'RESERVATION_CONVERTED_TO_DAILY_VISIT'
    WHERE r.id = $1 AND r.completed_at IS NOT NULL
  `, [fixture.reservationId]);
  assert.deepEqual(rows, [{
    status: "converted", title: fixture.title, visit_id: fixture.visitId, idempotency_key: fixture.key,
    invoice_id: fixture.invoiceId, request_key: "atelier-daily_visit:" + fixture.key, audited_visit_id: fixture.visitId,
  }]);
  await assert.rejects(client.query("DELETE FROM studio_daily_visits WHERE id = $1", [fixture.visitId]), {
    constraint: "studio_reservations_converted_visit_id_fkey",
  });
}

async function nativeBackupDrill(manifest: WorkspaceManifest, client: Client) {
  const destination = manifest.database + "_restore";
  const archive = join(manifest.environment.BACKUP_LOCAL_PATH, "recovery.dump");
  const source = new URL(manifest.databaseUrl);
  const target = new URL(source);
  target.pathname = "/" + destination;
  await client.query("CREATE TABLE public.drill_recovery (workspace text PRIMARY KEY)");
  await client.query("INSERT INTO public.drill_recovery VALUES ($1)", [manifest.id]);
  const document = await seedRecoveryDocument(client, manifest.id);
  const conversion = await seedRecoveryConversion(client, manifest.id);
  // Bind the new destination separately. The backup must never replace its identity.
  const dumpStart = performance.now();
  await nativeTool("pg_dump", ["--format=custom", "--no-owner", "--no-acl", "--exclude-table=public.platform_workspace_binding", "--file", archive], source);
  const dumpMs = Math.round(performance.now() - dumpStart);
  const archiveFile = await open(archive, "r");
  let archiveBytes: number;
  try {
    const header = Buffer.alloc(5);
    const { bytesRead } = await archiveFile.read(header, 0, header.length, 0);
    assert.equal(bytesRead, header.length);
    assert.equal(header.toString("ascii"), "PGDMP");
    archiveBytes = (await archiveFile.stat()).size;
  } finally { await archiveFile.close(); }

  const operator = new Client({ connectionString: process.env.ATELIER_PROVISION_OPERATOR_URL });
  await operator.connect();
  try {
    assert.match(destination, /^hekmat_atelier_drill_(alpha|beta)_restore$/);
    assert.match(manifest.role, /^hekmat_role_drill_(alpha|beta)$/);
    await operator.query(`CREATE DATABASE ${destination} TEMPLATE template0 ALLOW_CONNECTIONS false`);
    await operator.query(`REVOKE ALL ON DATABASE ${destination} FROM PUBLIC`);
    await operator.query(`GRANT CONNECT ON DATABASE ${destination} TO ${manifest.role}`);
    await operator.query(`ALTER DATABASE ${destination} ALLOW_CONNECTIONS true`);
    const restoreOwner = new URL(process.env.ATELIER_PROVISION_OPERATOR_URL!);
    restoreOwner.pathname = target.pathname;
    const owner = new Client({ connectionString: restoreOwner.toString() });
    await owner.connect();
    try {
      await owner.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
      await owner.query(`GRANT USAGE,CREATE ON SCHEMA public TO ${manifest.role}`);
      await owner.query("CREATE EXTENSION IF NOT EXISTS pgcrypto");
      await owner.query(`CREATE TABLE public.platform_workspace_binding (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton), workspace_id text NOT NULL
      )`);
      await owner.query("INSERT INTO public.platform_workspace_binding(workspace_id) VALUES ($1)", [manifest.id]);
      await owner.query(`GRANT SELECT ON public.platform_workspace_binding TO ${manifest.role}`);
    } finally { await owner.end(); }
  } finally { await operator.end(); }
  const restoreStart = performance.now();
  await nativeTool("pg_restore", [
    "--exit-on-error", "--single-transaction", "--no-owner", "--no-acl", "--no-comments", "-d", destination, archive,
  ], target);
  const restoreMs = Math.round(performance.now() - restoreStart);
  const verificationStart = performance.now();
  const restored = new Client({ connectionString: target.toString() });
  await restored.connect();
  try {
    assert(matchesWorkspaceIdentity((await restored.query(WORKSPACE_IDENTITY_SQL)).rows, { ...manifest, database: destination }));
    assert.deepEqual((await restored.query("SELECT workspace FROM public.drill_recovery")).rows, [{ workspace: manifest.id }]);
    assert.deepEqual((await restored.query("SELECT id FROM public.app_migrations ORDER BY id")).rows,
      (await client.query("SELECT id FROM public.app_migrations ORDER BY id")).rows);
    await verifyRecoveredDocument(restored, document);
    await verifyRecoveredConversion(restored, conversion);
  } finally { await restored.end(); }
  console.log("ATELIER_NATIVE_BACKUP_RESOURCE", JSON.stringify({
    fixture: manifest.id,
    archiveBytes,
    dumpMs,
    restoreMs,
    verificationMs: Math.round(performance.now() - verificationStart),
    nodeProcessPeakRssKiB: process.resourceUsage().maxRSS,
  }));
  return { ...manifest, database: destination };
}

async function run() {
  assert(process.env.CI === "true" && process.env.GITHUB_ACTIONS === "true", "Disposable CI runner required.");
  const operator = new URL(process.env.ATELIER_PROVISION_OPERATOR_URL!);
  assert.equal(operator.hostname, "127.0.0.1");
  assert(Number(operator.port) >= 55432 && Number(operator.port) <= 55449);
  const [alpha, beta] = await Promise.all([workspace("drill-alpha"), workspace("drill-beta")]);
  try {
    assert.notEqual(alpha.manifest.environment.BACKUP_LOCAL_PATH, beta.manifest.environment.BACKUP_LOCAL_PATH);
    await Promise.all([crossTenantConnection(alpha.manifest, beta.manifest), crossTenantConnection(beta.manifest, alpha.manifest)]);
    for (const { manifest, client } of [alpha, beta]) {
      assert(matchesWorkspaceIdentity((await client.query(WORKSPACE_IDENTITY_SQL)).rows, manifest));
      for (const table of ["customers", "accounts", "employee_accounts", "studio_contracts"]) {
        assert.equal((await client.query(`SELECT count(*)::int AS count FROM public.${table}`)).rows[0].count, 0);
      }
    }
    const [restoreAlpha, restoreBeta] = await Promise.all([nativeBackupDrill(alpha.manifest, alpha.client), nativeBackupDrill(beta.manifest, beta.client)]);
    await Promise.all([crossTenantConnection(alpha.manifest, restoreBeta), crossTenantConnection(beta.manifest, restoreAlpha)]);
    console.log("Two empty migrated workspaces, idempotent provisioning, native database recovery, historical document reconstruction, linked reservation recovery, and cross-workspace database grants verified.");
  } finally { await Promise.all([alpha.client.end(), beta.client.end()]); }
}

void run().catch(() => { console.error("Dedicated workspace verification failed."); process.exitCode = 1; });
