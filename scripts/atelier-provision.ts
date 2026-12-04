import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { Client } from "pg";
import { assertPrivateDirectory, checkedOperatorUrl, createWorkspaceIntent, makeWorkspaceManifest, parseProvisionRequest, postgresScramVerifier,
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
  const intentPath = join(dir, "intent.json");
  let stage = "preflight";
  const expected = makeWorkspaceManifest(req, operator, root);
  if (expected.database === legacy) throw new Error("Never provision against the legacy database.");
  const verifyManifest = (prior: WorkspaceManifest) => {
    const connection = new URL(prior.databaseUrl);
    if (prior.version !== 1 || prior.id !== req.id || prior.label !== req.label || prior.port !== req.port ||
        prior.database !== expected.database || prior.role !== expected.role ||
        connection.host !== operator.host || connection.username !== expected.role ||
        connection.pathname !== "/" + expected.database || connection.search || connection.hash ||
        prior.environment.DATABASE_URL !== prior.databaseUrl ||
        prior.environment.ATELIER_WORKSPACE_ID !== req.id || prior.environment.PORT !== String(req.port) ||
        prior.environment.BACKUP_LOCAL_PATH !== expected.environment.BACKUP_LOCAL_PATH) {
      throw new Error("Workspace already exists with different settings.");
    }
    return prior;
  };
  const client = new Client({ connectionString: operator.toString(), connectionTimeoutMillis: 2500, statement_timeout: 15000 });
  client.on("error", () => { console.error("Provisioning lock connection lost."); process.exit(1); });
  try {
    await client.connect();
    const { rows: [lock] } = await client.query("SELECT pg_try_advisory_lock(763041, 33) AS acquired");
    if (lock.acquired !== true) throw new Error("Another provisioner is processing this cluster.");
    if (existsSync(dir)) await assertPrivateDirectory(dir);
    if (existsSync(manifestPath)) {
      const prior = verifyManifest(await readPrivateManifest(manifestPath));
      await checkDatabase(prior);
      await unlink(intentPath).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
      console.log(JSON.stringify({ id: req.id, label: req.label, port: req.port, status: "already-prepared" }));
      return;
    }
    const resume = existsSync(intentPath);
    if (existsSync(dir) && !resume) throw new Error("Previous provisioning has no recoverable intent.");
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-z][a-z0-9-]{1,39}$/.test(entry.name) || entry.name === req.id) continue;
      const path = join(root, entry.name);
      await assertPrivateDirectory(path);
      const complete = join(path, "provisioned.json");
      const other = await readPrivateManifest(existsSync(complete) ? complete : join(path, "intent.json"));
      if (other.port === req.port) throw new Error("An atelier already reserves that backend port.");
    }
    const manifest = resume ? verifyManifest(await readPrivateManifest(intentPath)) : expected;
    const db = sqlIdentifier(manifest.database), role = sqlIdentifier(manifest.role);
    const { rows: [info] } = await client.query(`SELECT
      EXISTS (SELECT 1 FROM pg_database WHERE datname=$1) AS database,
      EXISTS (SELECT 1 FROM pg_roles WHERE rolname=$2) AS role,
      EXISTS (SELECT 1 FROM pg_database WHERE datname=$3) AS legacy,
      EXISTS (SELECT 1 FROM pg_database WHERE datname=$1 AND datdba=current_user::regrole) AS owns_database,
      EXISTS (SELECT 1 FROM pg_roles r JOIN pg_auth_members m ON m.roleid=r.oid
        WHERE r.rolname=$2 AND m.member=current_user::regrole AND m.admin_option
           AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
      ) AS owns_role`, [manifest.database, manifest.role, legacy]);
    if ((!resume && (info.database || info.role)) ||
        (info.database && (!info.owns_database || !info.role)) || (info.role && !info.owns_role)) {
      throw new Error("An unmatched database or role exists; nothing adopted.");
    }
    if (dedicated) {
      if (info.legacy) throw new Error("The legacy database must not exist on the dedicated cluster.");
      const { rows } = await client.query(`SELECT a.cluster_anchor,
        r.rolcreatedb AND r.rolcreaterole AND NOT (r.rolsuper OR r.rolreplication OR r.rolbypassrls)
          AND c.relowner<>r.oid
          AND NOT has_table_privilege(r.oid,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') AS scoped,
        EXISTS (SELECT 1 FROM pg_database WHERE datname=a.cluster_anchor) AS anchor_exists,
        NOT EXISTS (SELECT 1 FROM pg_database d WHERE d.datallowconn AND NOT d.datistemplate
          AND (d.datname <> 'postgres' AND d.datname !~ '^hekmat_atelier_[a-z0-9_]+$'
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
    }
    if (!resume) await createWorkspaceIntent(root, manifest);
    stage = "role";
    if (!info.role) {
      const verifier = postgresScramVerifier(new URL(manifest.databaseUrl).password);
      await client.query(`CREATE ROLE ${role} LOGIN PASSWORD '${verifier}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
    }
    stage = "database";
    if (!info.database) await client.query(`CREATE DATABASE ${db} TEMPLATE template0 ALLOW_CONNECTIONS false`);
    await client.query(`REVOKE ALL ON DATABASE ${db} FROM PUBLIC`);
    await client.query(`GRANT CONNECT, TEMPORARY ON DATABASE ${db} TO ${role}`);
    await client.query(`ALTER DATABASE ${db} ALLOW_CONNECTIONS true`);
    stage = "isolated binding";
    const boundUrl = new URL(operator);
    boundUrl.pathname = "/" + manifest.database;
    const owner = new Client({ connectionString: boundUrl.toString(), connectionTimeoutMillis: 2500, statement_timeout: 8000 });
    try {
      await owner.connect();
      await owner.query("BEGIN");
      await owner.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
      await owner.query(`GRANT USAGE,CREATE ON SCHEMA public TO ${role}`);
      await owner.query(`CREATE TABLE IF NOT EXISTS public.platform_workspace_binding (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
        workspace_id text NOT NULL CHECK (workspace_id ~ '^[a-z][a-z0-9-]{1,39}$')
      )`);
      await owner.query("INSERT INTO public.platform_workspace_binding(workspace_id) VALUES ($1) ON CONFLICT (singleton) DO NOTHING", [manifest.id]);
      const { rows: [binding] } = await owner.query("SELECT workspace_id FROM public.platform_workspace_binding WHERE singleton=true");
      if (binding?.workspace_id !== manifest.id) throw new Error("Workspace binding conflict.");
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
    await unlink(intentPath);
    console.log(JSON.stringify({ id: req.id, label: req.label, port: req.port, status: "prepared" }));
  } catch (error) {
    if (stage === "preflight" && error instanceof Error && !("code" in error)) throw error;
    throw new Error("Provisioning stopped during " + stage + ". No application was activated; inspect the disposable workspace before recovery.");
  } finally {
    await client.end().catch(() => undefined);
  }
}

void provision().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Local atelier provisioning failed.");
  process.exitCode = 1;
});
