import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { Client } from "pg";
import { assertPrivateDirectory, checkedOperatorUrl, createWorkspaceState, makeWorkspaceManifest, parseProvisionRequest, postgresScramVerifier,
  readPrivateManifest, writeWorkspaceManifest, type WorkspaceManifest } from "../src/lib/atelierProvisioning";
import { matchesWorkspaceIdentity, WORKSPACE_IDENTITY_SQL } from "../src/lib/workspaceBinding";

const exec = promisify(execFile);
const sqlIdentifier = (identifier: string) => {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(identifier)) throw new Error("Invalid internal PostgreSQL identity.");
  return '"' + identifier + '"';
};
const runChildEnv = () => Object.fromEntries(
  Object.entries(process.env).filter(([key, value]) => value !== undefined &&
    ["PATH", "HOME", "TZ", "LANG", "LC_ALL", "NODE_EXTRA_CA_CERTS", "LD_LIBRARY_PATH"].includes(key)),
) as Record<string, string>;

async function checkDatabase(manifest: WorkspaceManifest) {
  const c = new Client({ connectionString: manifest.databaseUrl, connectionTimeoutMillis: 2500, statement_timeout: 8000 });
  try {
    await c.connect();
    const result = await c.query(WORKSPACE_IDENTITY_SQL);
    if (!matchesWorkspaceIdentity(result.rows, manifest)) throw new Error("Bound role and database did not match.");
    const { rows } = await c.query("SELECT to_regclass('public.employee_accounts') IS NOT NULL AS ready");
    if (rows[0]?.ready !== true) throw new Error("Workspace schema is not ready.");
  } finally { await c.end().catch(() => undefined); }
}

async function provision() {
  const [id, label, port, ...extra] = process.argv.slice(2);
  const dedicated = process.env.ATELIER_PROVISION_SCOPE === "dedicated";
  if (!id || !label || !port || extra.length || (!dedicated && process.env.ATELIER_PROVISION_LOCAL !== "yes")) {
    throw new Error("Provisioning requires a reviewed dedicated cluster or an explicitly enabled disposable local workspace.");
  }
  const clusterAnchor = process.env.ATELIER_PROVISION_CLUSTER_ANCHOR || "";
  if (dedicated && !/^hekmat_atelier_[a-z0-9_]{1,39}$/.test(clusterAnchor)) throw new Error("The dedicated Atelier cluster anchor is required.");
  const req = parseProvisionRequest(id, label, port);
  const root = process.env.ATELIER_PROVISION_STATE || "";
  const legacy = process.env.ATELIER_PROVISION_LEGACY_DATABASE || "";
  sqlIdentifier(legacy);
  const operator = checkedOperatorUrl(process.env.ATELIER_PROVISION_OPERATOR_URL || "");
  await assertPrivateDirectory(root);
  const dir = join(root, req.id);
  const manifestPath = join(dir, "provisioned.json");
  const lock = join(root, ".provisioning.lease");
  let stage = "preflight";
  // A stale lease requires operator review: never infer that interrupted DDL is safe to repeat.
  await writeFile(lock, req.id + "\n", { flag: "wx", mode: 0o600 }).catch(() => { throw new Error("Provisioning lease exists or cannot be acquired; inspect the private directory first."); });
  try {
    if (existsSync(dir)) {
      await assertPrivateDirectory(dir);
      if (!existsSync(manifestPath)) throw new Error("Previous provisioning is unfinished; do not retry before operator review.");
      const prior = await readPrivateManifest(manifestPath);
      const expected = makeWorkspaceManifest(req, operator, root);
      if (prior.version !== 1 || prior.id !== req.id || prior.label !== req.label || prior.port !== req.port ||
          prior.database !== expected.database || prior.role !== expected.role ||
          new URL(prior.databaseUrl).host !== operator.host) throw new Error("Workspace already exists with different settings.");
      await checkDatabase(prior);
      console.log(JSON.stringify({ id: req.id, label: req.label, port: req.port, status: "already-prepared" }));
      return;
    }
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-z][a-z0-9-]{1,39}$/.test(entry.name)) continue;
      const path = join(root, entry.name);
      await assertPrivateDirectory(path);
      if (!existsSync(join(path, "provisioned.json"))) throw new Error("A prior workspace is unfinished; operator review required.");
      const existing = await readPrivateManifest(join(path, "provisioned.json"));
      if (existing.port === req.port) throw new Error("An atelier already reserves that backend port.");
    }
    const manifest = makeWorkspaceManifest(req, operator, root);
    if (manifest.database === legacy) throw new Error("Never provision against the legacy database.");
    const db = sqlIdentifier(manifest.database), role = sqlIdentifier(manifest.role);
    const client = new Client({ connectionString: operator.toString(), connectionTimeoutMillis: 2500, statement_timeout: 15000 });
    try {
      await client.connect();
      const { rows: [info] } = await client.query("SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname=$1) AS database, EXISTS (SELECT 1 FROM pg_roles WHERE rolname=$2) AS role, EXISTS (SELECT 1 FROM pg_database WHERE datname=$3) AS legacy", [manifest.database, manifest.role, legacy]);
      if (info.database || info.role) throw new Error("An unmatched database or role exists; nothing adopted.");
      if (dedicated) {
        if (info.legacy) throw new Error("The legacy database must not exist on the dedicated cluster.");
        const { rows } = await client.query(`SELECT a.cluster_anchor, a.operator_role,
          r.rolcreatedb AND r.rolcreaterole AND NOT (r.rolsuper OR r.rolreplication OR r.rolbypassrls)
            AND c.relowner<>r.oid
            AND NOT has_table_privilege(r.oid,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') AS scoped,
          EXISTS (SELECT 1 FROM pg_database WHERE datname=a.cluster_anchor) AS anchor_exists,
          NOT EXISTS (SELECT 1 FROM pg_database d WHERE d.datallowconn AND NOT d.datistemplate
            AND (d.datname <> 'postgres' AND d.datname !~ '^hekmat_atelier_[a-z0-9_]+
        // Explicitly refuse clusters where new arbitrary roles inherit legacy CONNECT via PUBLIC.
        const { rows: [acl] } = await client.query(`SELECT EXISTS (SELECT 1 FROM pg_database d, LATERAL
        aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a
        WHERE d.datname=$1 AND a.grantee=0 AND a.privilege_type='CONNECT') AS public_connect`, [legacy]);
        if (acl.public_connect !== false) throw new Error("Legacy database must not grant PUBLIC connect; no change was made.");
      }
      await createWorkspaceState(dir);
      stage = "role";
      const verifier = postgresScramVerifier(new URL(manifest.databaseUrl).password);
      await client.query(`CREATE ROLE ${role} LOGIN PASSWORD '${verifier}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
      stage = "database";
      await client.query(`CREATE DATABASE ${db} TEMPLATE template0 ALLOW_CONNECTIONS false`);
      await client.query(`REVOKE ALL ON DATABASE ${db} FROM PUBLIC`);
      await client.query(`GRANT CONNECT, TEMPORARY ON DATABASE ${db} TO ${role}`);
      await client.query(`ALTER DATABASE ${db} ALLOW_CONNECTIONS true`);
    } finally { await client.end().catch(() => undefined); }
    stage = "isolated binding";
    const boundUrl = new URL(operator);
    boundUrl.pathname = "/" + manifest.database;
    const owner = new Client({ connectionString: boundUrl.toString(), connectionTimeoutMillis: 2500, statement_timeout: 8000 });
    try {
      await owner.connect();
      await owner.query("BEGIN");
      await owner.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
      await owner.query(`GRANT USAGE,CREATE ON SCHEMA public TO ${role}`);
      await owner.query(`CREATE TABLE public.platform_workspace_binding (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
        workspace_id text NOT NULL CHECK (workspace_id ~ '^[a-z][a-z0-9-]{1,39}$')
      )`);
      await owner.query("INSERT INTO public.platform_workspace_binding(workspace_id) VALUES ($1)", [manifest.id]);
      await owner.query(`GRANT SELECT ON public.platform_workspace_binding TO ${role}`);
      // pgcrypto is optional in the app, but installing as owner avoids noise in migration.
      await owner.query("CREATE EXTENSION IF NOT EXISTS pgcrypto");
      await owner.query("COMMIT");
    } finally { await owner.end().catch(() => undefined); }
    stage = "schema migration";
    await exec(process.execPath, ["--import", "tsx", "scripts/migrate.ts"], {
      cwd: process.cwd(), env: { ...runChildEnv(), ...manifest.environment, NODE_ENV: "development" }, timeout: 90000,
    });
    stage = "verification";
    await checkDatabase(manifest);
    const verifier = new Client({ connectionString: manifest.databaseUrl, connectionTimeoutMillis: 2500 });
    try {
      await verifier.connect();
      const { rows: [row] } = await verifier.query(`SELECT (NOT EXISTS (SELECT 1 FROM public.accounts)
        AND NOT EXISTS (SELECT 1 FROM public.employee_accounts) AND NOT EXISTS (SELECT 1 FROM public.customers)
        AND NOT EXISTS (SELECT 1 FROM public.studio_contracts)) AS clean`);
      if (row.clean !== true) throw new Error("The new atelier did not remain empty.");
    } finally { await verifier.end().catch(() => undefined); }
    stage = "private manifest";
    await writeWorkspaceManifest(dir, manifest);
    console.log(JSON.stringify({ id: req.id, label: req.label, port: req.port, status: "prepared" }));
  } catch (error) {
    if (stage === "preflight" && error instanceof Error && !("code" in error)) throw error;
    throw new Error("Provisioning stopped during " + stage + ". No application was activated; inspect the disposable workspace before recovery.");
  } finally {
    const { unlink } = await import("node:fs/promises");
    // Only the lease created successfully by this invocation is removed.
    if ((await lstat(lock).catch(() => null))?.isFile()) await unlink(lock);
  }
}

void provision().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Local atelier provisioning failed.");
  process.exitCode = 1;
});

              OR EXISTS (SELECT 1 FROM aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) acl
                WHERE acl.grantee=0 AND acl.privilege_type='CONNECT'))) AS isolated
          FROM public.hekmat_atelier_provisioning_anchor a
          JOIN pg_roles r ON r.rolname=current_user AND r.rolname=a.operator_role
          JOIN pg_class c ON c.oid='public.hekmat_atelier_provisioning_anchor'::regclass
          WHERE a.singleton=true`);
        if (rows.length !== 1 || rows[0].cluster_anchor !== clusterAnchor ||
            rows[0].scoped !== true || rows[0].anchor_exists !== true || rows[0].isolated !== true) {
          throw new Error("Dedicated Atelier cluster attestation failed; no database change was made.");
        }
      } else {
        if (!info.legacy) throw new Error("The configured legacy database was not found.");
      // Explicitly refuse clusters where new arbitrary roles inherit legacy CONNECT via PUBLIC.
      const { rows: [acl] } = await client.query(`SELECT EXISTS (SELECT 1 FROM pg_database d, LATERAL
        aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a
        WHERE d.datname=$1 AND a.grantee=0 AND a.privilege_type='CONNECT') AS public_connect`, [legacy]);
      if (acl.public_connect !== false) throw new Error("Legacy database must not grant PUBLIC connect; no change was made.");
      await createWorkspaceState(dir);
      stage = "role";
      const verifier = postgresScramVerifier(new URL(manifest.databaseUrl).password);
      await client.query(`CREATE ROLE ${role} LOGIN PASSWORD '${verifier}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
      stage = "database";
      await client.query(`CREATE DATABASE ${db} TEMPLATE template0 ALLOW_CONNECTIONS false`);
      await client.query(`REVOKE ALL ON DATABASE ${db} FROM PUBLIC`);
      await client.query(`GRANT CONNECT, TEMPORARY ON DATABASE ${db} TO ${role}`);
      await client.query(`ALTER DATABASE ${db} ALLOW_CONNECTIONS true`);
    } finally { await client.end().catch(() => undefined); }
    stage = "isolated binding";
    const boundUrl = new URL(operator);
    boundUrl.pathname = "/" + manifest.database;
    const owner = new Client({ connectionString: boundUrl.toString(), connectionTimeoutMillis: 2500, statement_timeout: 8000 });
    try {
      await owner.connect();
      await owner.query("BEGIN");
      await owner.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
      await owner.query(`GRANT USAGE,CREATE ON SCHEMA public TO ${role}`);
      await owner.query(`CREATE TABLE public.platform_workspace_binding (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
        workspace_id text NOT NULL CHECK (workspace_id ~ '^[a-z][a-z0-9-]{1,39}$')
      )`);
      await owner.query("INSERT INTO public.platform_workspace_binding(workspace_id) VALUES ($1)", [manifest.id]);
      await owner.query(`GRANT SELECT ON public.platform_workspace_binding TO ${role}`);
      // pgcrypto is optional in the app, but installing as owner avoids noise in migration.
      await owner.query("CREATE EXTENSION IF NOT EXISTS pgcrypto");
      await owner.query("COMMIT");
    } finally { await owner.end().catch(() => undefined); }
    stage = "schema migration";
    await exec(process.execPath, ["--import", "tsx", "scripts/migrate.ts"], {
      cwd: process.cwd(), env: { ...runChildEnv(), ...manifest.environment, NODE_ENV: "development" }, timeout: 90000,
    });
    stage = "verification";
    await checkDatabase(manifest);
    const verifier = new Client({ connectionString: manifest.databaseUrl, connectionTimeoutMillis: 2500 });
    try {
      await verifier.connect();
      const { rows: [row] } = await verifier.query(`SELECT (NOT EXISTS (SELECT 1 FROM public.accounts)
        AND NOT EXISTS (SELECT 1 FROM public.employee_accounts) AND NOT EXISTS (SELECT 1 FROM public.customers)
        AND NOT EXISTS (SELECT 1 FROM public.studio_contracts)) AS clean`);
      if (row.clean !== true) throw new Error("The new atelier did not remain empty.");
    } finally { await verifier.end().catch(() => undefined); }
    stage = "private manifest";
    await writeWorkspaceManifest(dir, manifest);
    console.log(JSON.stringify({ id: req.id, label: req.label, port: req.port, status: "prepared" }));
  } catch (error) {
    if (stage === "preflight" && error instanceof Error && !("code" in error)) throw error;
    throw new Error("Provisioning stopped during " + stage + ". No application was activated; inspect the disposable workspace before recovery.");
  } finally {
    const { unlink } = await import("node:fs/promises");
    // Only the lease created successfully by this invocation is removed.
    if ((await lstat(lock).catch(() => null))?.isFile()) await unlink(lock);
  }
}

void provision().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Local atelier provisioning failed.");
  process.exitCode = 1;
});
