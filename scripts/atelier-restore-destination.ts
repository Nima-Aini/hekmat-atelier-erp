import { createHmac } from "node:crypto";
import { Client } from "pg";
import { checkedOperatorUrl, postgresScramVerifier, type WorkspaceManifest } from "../src/lib/atelierProvisioning";
import { matchesWorkspaceIdentity, WORKSPACE_IDENTITY_SQL } from "../src/lib/workspaceBinding";

export async function provisionRestoreDestination(manifest: WorkspaceManifest) {
  const part = manifest.id.replaceAll("-", "_");
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(part) || part.startsWith("restore_")) throw new Error("Reserved workspace identifier.");
  const database = "hekmat_atelier_restore_" + part;
  const role = "hekmat_restore_" + part;
  const operator = checkedOperatorUrl(process.env.ATELIER_PROVISION_OPERATOR_URL || "");
  const target = new URL(operator);
  target.pathname = "/" + database;
  target.username = role;
  target.password = createHmac("sha256", manifest.environment.AUTH_SECRET).update("hekmat-isolated-restore:" + database).digest("hex");
  const ownerUrl = new URL(operator);
  ownerUrl.pathname = target.pathname;
  const connect = (url: URL) => new Client({ connectionString: url.toString(), connectionTimeoutMillis: 2500, statement_timeout: 8000 });
  const control = connect(operator);
  try {
    await control.connect();
    const { rows: [scope] } = await control.query(`SELECT
      EXISTS(SELECT 1 FROM public.hekmat_atelier_provisioning_anchor WHERE operator_role=current_user AND cluster_anchor=$1) AS trusted,
      EXISTS(SELECT 1 FROM pg_roles WHERE rolname=$2) AS has_role,
      EXISTS(SELECT 1 FROM pg_database WHERE datname=$3) AS has_db,
      EXISTS(SELECT 1 FROM pg_database WHERE datname=$3 AND datdba=current_user::regrole) AS owns_db,
      EXISTS(SELECT 1 FROM pg_roles r JOIN pg_auth_members m ON m.roleid=r.oid
        WHERE r.rolname=$2 AND m.member=current_user::regrole AND m.admin_option AND r.rolcanlogin AND
        NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)) AS manages_role`,
    [process.env.ATELIER_PROVISION_CLUSTER_ANCHOR, role, database]);
    if (scope.trusted !== true || (scope.has_role && !scope.manages_role) ||
        (scope.has_db && (!scope.owns_db || !scope.has_role))) throw new Error("Restore destination ownership mismatch.");
    if (!scope.has_role) {
      const verifier = postgresScramVerifier(target.password);
      await control.query(`CREATE ROLE ${role} LOGIN PASSWORD '${verifier}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2`);
    }
    if (!scope.has_db) await control.query(`CREATE DATABASE ${database} TEMPLATE template0 ALLOW_CONNECTIONS false`);
    await control.query(`REVOKE ALL ON DATABASE ${database} FROM PUBLIC`);
    await control.query(`GRANT CONNECT ON DATABASE ${database} TO ${role}`);
    await control.query(`ALTER DATABASE ${database} ALLOW_CONNECTIONS true`);
  } finally { await control.end().catch(() => undefined); }

  const owner = connect(ownerUrl);
  try {
    await owner.connect();
    await owner.query("BEGIN");
    await owner.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
    await owner.query(`GRANT USAGE,CREATE ON SCHEMA public TO ${role}`);
    await owner.query("CREATE EXTENSION IF NOT EXISTS pgcrypto");
    await owner.query(`CREATE TABLE IF NOT EXISTS public.platform_workspace_binding (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton), workspace_id text NOT NULL
    )`);
    await owner.query("INSERT INTO public.platform_workspace_binding(workspace_id) VALUES ($1) ON CONFLICT (singleton) DO NOTHING", [manifest.id]);
    await owner.query(`GRANT SELECT ON public.platform_workspace_binding TO ${role}`);
    await owner.query("COMMIT");
  } finally { await owner.end().catch(() => undefined); }

  const bound = connect(target);
  try {
    await bound.connect();
    if (!matchesWorkspaceIdentity((await bound.query(WORKSPACE_IDENTITY_SQL)).rows, { database, role, id: manifest.id })) {
      throw new Error("Restore destination binding mismatch.");
    }
  } finally { await bound.end().catch(() => undefined); }
  return target.toString();
}
