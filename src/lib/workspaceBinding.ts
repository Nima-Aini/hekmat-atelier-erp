export const WORKSPACE_ID = /^[a-z][a-z0-9-]{1,39}$/;

export const WORKSPACE_IDENTITY_SQL = `
  SELECT current_database() AS database, current_user AS role, b.workspace_id AS workspace,
    NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid)
      AND c.relowner<>r.oid
      AND NOT has_table_privilege(r.oid,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') AS restricted
  FROM public.platform_workspace_binding b
  JOIN pg_catalog.pg_roles r ON r.rolname=current_user
  JOIN pg_catalog.pg_class c ON c.oid='public.platform_workspace_binding'::regclass
  WHERE b.singleton=true
`;

export function matchesWorkspaceIdentity(rows: unknown[], target: { database: string; role: string; id: string }) {
  if (rows.length !== 1 || typeof rows[0] !== "object" || !rows[0]) return false;
  const stamp = rows[0] as Record<string, unknown>;
  return stamp.database === target.database && stamp.role === target.role && stamp.workspace === target.id && stamp.restricted === true;
}

type QueryClient = { query: (sql: string) => Promise<{ rows: unknown[] }> };
type WorkspaceEnv = Readonly<Record<string, string | undefined>>;

export async function requiresWorkspaceBootstrap(client: QueryClient | null, driver: "postgres" | "pglite", env: WorkspaceEnv = process.env) {
  const id = env.ATELIER_WORKSPACE_ID?.trim();
  if (driver !== "postgres") {
    if (id) throw new Error("An isolated atelier requires a bound PostgreSQL database.");
    return false;
  }
  if (!client) throw new Error("Could not check the workspace database binding.");
  try {
    const { rows } = await client.query("SELECT to_regclass('public.platform_workspace_binding') IS NOT NULL AS bound");
    const bound = (rows[0] as { bound?: boolean } | undefined)?.bound;
    if (typeof bound !== "boolean") throw new Error("Unknown workspace binding status.");
    if (!bound && !id) return false;
    if (!bound || !id || !WORKSPACE_ID.test(id)) throw new Error("The atelier workspace ID and database binding must match.");
    const url = new URL(env.DATABASE_URL || "");
    const expected = { id, database: decodeURIComponent(url.pathname.slice(1)), role: decodeURIComponent(url.username) };
    const identity = await client.query(WORKSPACE_IDENTITY_SQL);
    if (!matchesWorkspaceIdentity(identity.rows, expected)) throw new Error("The isolated database or its dedicated role did not match.");
    return true;
  } catch {
    // Invalid connection configuration and database errors can contain credential-bearing text.
    throw new Error("Could not validate an isolated atelier database binding; migration refused.");
  }
}
