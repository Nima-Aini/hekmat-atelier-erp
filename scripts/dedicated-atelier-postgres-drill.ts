import { execFile } from "node:child_process";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { Client } from "pg";
import { readPrivateManifest, type WorkspaceManifest } from "../src/lib/atelierProvisioning";
import { matchesWorkspaceIdentity, WORKSPACE_IDENTITY_SQL } from "../src/lib/workspaceBinding";

const exec = promisify(execFile);
const tools = "/usr/lib/postgresql/16/bin";
const root = process.env.ATELIER_PROVISION_STATE!;

async function workspace(id: string) {
  const manifest = await readPrivateManifest(join(root, id, "provisioned.json"));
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

async function nativeBackupDrill(manifest: WorkspaceManifest, client: Client) {
  const destination = manifest.database + "_restore";
  const archive = join(manifest.environment.BACKUP_LOCAL_PATH, "recovery.dump");
  const source = new URL(manifest.databaseUrl);
  const target = new URL(source);
  target.pathname = "/" + destination;
  await client.query("CREATE TABLE public.drill_recovery (workspace text PRIMARY KEY)");
  await client.query("INSERT INTO public.drill_recovery VALUES ($1)", [manifest.id]);
  // Bind the new destination separately. The backup must never replace its identity.
  await nativeTool("pg_dump", ["--format=custom", "--no-owner", "--no-acl", "--exclude-table=public.platform_workspace_binding", "--file", archive], source);
  assert.equal((await readFile(archive)).subarray(0, 5).toString(), "PGDMP");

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
  await nativeTool("pg_restore", [
    "--exit-on-error", "--single-transaction", "--no-owner", "--no-acl", "--no-comments", "-d", destination, archive,
  ], target);
  const restored = new Client({ connectionString: target.toString() });
  await restored.connect();
  try {
    assert(matchesWorkspaceIdentity((await restored.query(WORKSPACE_IDENTITY_SQL)).rows, { ...manifest, database: destination }));
    assert.deepEqual((await restored.query("SELECT workspace FROM public.drill_recovery")).rows, [{ workspace: manifest.id }]);
    assert.deepEqual((await restored.query("SELECT id FROM public.app_migrations ORDER BY id")).rows,
      (await client.query("SELECT id FROM public.app_migrations ORDER BY id")).rows);
  } finally { await restored.end(); }
  return { ...manifest, database: destination };
}

async function run() {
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
    console.log("Two empty migrated workspaces, idempotent provisioning, native database recovery, and cross-workspace database grants verified.");
  } finally { await Promise.all([alpha.client.end(), beta.client.end()]); }
}

void run().catch(() => { console.error("Dedicated workspace verification failed."); process.exitCode = 1; });
