import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { NextRequest } from "next/server";
import { PLATFORM_COOKIE, hashWorkspacePassword, issuePlatformSession, parseAccountPatch, readPlatformConfig, validPlatformLogin, validPlatformSession } from "@/lib/platformAccounts";
import { requiresWorkspaceBootstrap } from "@/lib/workspaceBinding";
import * as session from "@/app/api/platform/session/route";
import * as accounts from "@/app/api/platform/accounts/route";

const fixtures = vi.hoisted(() => ({ entries: new Map<string, { query: (sql: string, values?: unknown[]) => Promise<unknown>; identity: object }>() }));
vi.mock("pg", () => ({ Pool: class {
  constructor(private options: { connectionString: string }) {}
  on() {}
  async end() {}
  async connect() {
    const key = new URL(this.options.connectionString).pathname.slice(1);
    const fixture = fixtures.entries.get(key);
    if (!fixture) throw new Error("Unconfigured disposable fixture.");
    return {
      release() {},
      query(sql: string, params?: unknown[]) {
        // Only transport and cluster role metadata are simulated; all application SQL executes in PostgreSQL/WASM.
        if (sql.includes("FROM public.platform_workspace_binding")) return Promise.resolve({ rows: [fixture.identity] });
        return fixture.query(sql, params);
      },
    };
  }
} }));

const workspaceUrl = (db: string) => "postgresql://" + db + "_role:local_fixture@localhost/" + db;
const adminPassword = "platform-fixture-only-password";
const adminHash = hashWorkspacePassword(adminPassword);
const base = {
  PLATFORM_ACCOUNTS_ENABLED: "true",
  PLATFORM_ADMIN_USERNAME: "platform-fixture-admin",
  PLATFORM_ADMIN_PASSWORD_HASH: adminHash,
  PLATFORM_SESSION_SECRET: "ab".repeat(32),
  PLATFORM_DB_TLS: "local-only",
  DATABASE_URL: workspaceUrl("legacy"),
  PLATFORM_ATELIERS_JSON: JSON.stringify(["alpha", "beta"].map(id => ({ id, label: id, databaseUrl: workspaceUrl(id) }))),
};

const ddl = `
CREATE TABLE roles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text);
CREATE TABLE employees(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text UNIQUE, name text, mobile text,
  cooperation_type text, role text, status text DEFAULT 'active', offboarding_stage text DEFAULT 'active');
CREATE TABLE employee_accounts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid UNIQUE REFERENCES employees,
  username text UNIQUE, password_hash text, role_id uuid REFERENCES roles, status text, last_login_at timestamp,
  session_invalid_before timestamp, updated_at timestamp);
CREATE TABLE audit_logs(action text,entity_type text,entity_id uuid,user_id text,user_name text,details jsonb);
CREATE TABLE system_settings(id text PRIMARY KEY, business_name text, ai_enabled boolean);
CREATE TABLE customers(id int);
CREATE TABLE studio_customers(id int);
CREATE TABLE projects(id int);
CREATE TABLE studio_projects(id int);
CREATE TABLE studio_contracts(id int);
CREATE TABLE studio_personnel(id int);
CREATE TABLE invoices(id int);
CREATE TABLE accounts(id int);
CREATE TABLE payments(id int);
CREATE TABLE expenses(id int);
INSERT INTO roles(code) VALUES('admin'),('atelier_personnel');
`;
const stores: Record<string, PGlite> = {};
let platformCookie = "";
function req(path: string, method = "GET", data?: object, cookie = platformCookie, origin = "http://localhost:3000") {
  return new NextRequest("http://localhost:3000/api/platform/" + path, { method, headers: {
    host: "localhost:3000", origin, ...(cookie ? { cookie } : {}), ...(data ? { "content-type": "application/json" } : {}),
  }, ...(data ? { body: JSON.stringify(data) } : {}) });
}
const admin = (workspace: string) => ({ name: workspace, mobile: "09000000000", username: "manager", password: "tenant-fixture-passphrase" });

beforeAll(async () => {
  for (const id of ["alpha", "beta"]) {
    const db = new PGlite();
    await db.exec(ddl);
    stores[id] = db;
    fixtures.entries.set(id, { query: (q, p) => db.query(q, p), identity: { database: id, role: id + "_role", workspace: id, restricted: true } });
  }
});
afterAll(async () => {
  for (const db of Object.values(stores)) await db.close();
});
afterEach(() => vi.unstubAllEnvs());

describe("platform account controls", () => {
  it("fails closed by default and rejects a database/role shared with legacy", () => {
    expect(readPlatformConfig({})).toBeNull();
    expect(() => readPlatformConfig({ ...base, PLATFORM_ATELIERS_JSON: JSON.stringify([
      { id: "alpha", label: "Alpha", databaseUrl: workspaceUrl("legacy") },
    ]) })).toThrow();
    expect(() => readPlatformConfig({ ...base, NODE_ENV: "production" })).toThrow();
    expect(() => parseAccountPatch({ password: "short" })).toThrow();
    expect(() => parseAccountPatch({ passwordHash: adminHash })).toThrow();
  });

  it("uses a separate expiring, tamper-resistant session", () => {
    const cfg = readPlatformConfig(base)!;
    expect(validPlatformLogin(cfg, cfg.admin, adminPassword)).toBe(true);
    expect(validPlatformLogin(cfg, cfg.admin, adminPassword + "!")).toBe(false);
    const now = 1760000000000;
    const token = issuePlatformSession(cfg, now);
    expect(validPlatformSession(cfg, token, now)).toBe(true);
    expect(validPlatformSession(cfg, token + "a", now)).toBe(false);
    expect(validPlatformSession(cfg, token, now + 1_200_001)).toBe(false);
    expect(validPlatformSession({ ...cfg, passwordHash: hashWorkspacePassword("different") }, token, now)).toBe(false);
  });

  it("routes only through platform authentication and keeps initialized employee-account rows isolated", async () => {
    for (const [k,v] of Object.entries(base)) vi.stubEnv(k,v);
    expect((await accounts.GET(req("accounts?atelier=alpha", "GET", undefined, "employee_session=old"))).status).toBe(401);
    expect((await session.POST(req("session", "POST", { username: base.PLATFORM_ADMIN_USERNAME, password: adminPassword }, "", "http://outside.test"))).status).toBe(403);
    const login = await session.POST(req("session", "POST", { username: base.PLATFORM_ADMIN_USERNAME, password: adminPassword }, ""));
    expect(login.status).toBe(200);
    const issued = login.cookies.get(PLATFORM_COOKIE)!;
    expect(issued.httpOnly).toBe(true);
    expect(issued.path).toBe("/api/platform");
    platformCookie = PLATFORM_COOKIE + "=" + issued.value;
    const workspaceResponse = await (await session.GET(req("session"))).json();
    expect(workspaceResponse.workspaces).toEqual([{ id: "alpha", label: "alpha" }, { id: "beta", label: "beta" }]);
    expect((await accounts.GET(req("accounts?atelier=unknown"))).status).toBe(404);

    const initialized = await accounts.POST(req("accounts?atelier=alpha", "POST", admin("alpha")));
    const first = (await initialized.json()).account;
    expect(initialized.status).toBe(201);
    expect(first).toMatchObject({ name: "alpha", username: "manager", role: "admin" });
    expect(first).not.toHaveProperty("password");
    expect(first).not.toHaveProperty("passwordHash");
    expect((await stores.alpha.query("SELECT business_name FROM system_settings")).rows[0]).toEqual({ business_name: "alpha" });
    expect((await stores.alpha.query("SELECT * FROM customers")).rows).toEqual([]);
    expect((await accounts.POST(req("accounts?atelier=alpha", "POST", admin("again")))).status).toBe(409);
    expect((await (await accounts.GET(req("accounts?atelier=beta"))).json()).accounts).toEqual([]);
    expect((await accounts.PATCH(req(`accounts?atelier=beta&account=${first.id}`, "PATCH", { status: "inactive" }))).status).toBe(404);
    await stores.beta.exec("INSERT INTO customers VALUES(1)");
    expect((await accounts.POST(req("accounts?atelier=beta", "POST", admin("beta")))).status).toBe(409);

    // This is the same account table written by the existing atelier personnel-access service.
    const staff = (await stores.alpha.query<{ id: string }>(`
      WITH employee AS (INSERT INTO employees(code,name,mobile,role) VALUES('P-1','Secretary','09000000001','atelier_personnel') RETURNING id)
      INSERT INTO employee_accounts(employee_id,username,password_hash,role_id,status)
      SELECT employee.id,'secretary','original',roles.id,'inactive' FROM employee CROSS JOIN roles WHERE roles.code='atelier_personnel' RETURNING id
    `)).rows[0];
    const edited = await accounts.PATCH(req(`accounts?atelier=alpha&account=${staff.id}`, "PATCH", { password: "rotated-strong-fixture" }));
    expect(edited.status).toBe(200);
    expect((await edited.json()).account).toMatchObject({ username: "secretary", role: "atelier_personnel", status: "inactive" });
    const sql = await stores.alpha.query<{ password_hash: string; session_invalid_before: string }>(
      "SELECT password_hash, session_invalid_before FROM employee_accounts WHERE id=$1", [staff.id]);
    expect(sql.rows[0].password_hash).toMatch(/^[a-f0-9]{32}:[a-f0-9]{128}$/);
    expect(sql.rows[0].session_invalid_before).toBeTruthy();
    expect(JSON.stringify((await stores.alpha.query("SELECT details FROM audit_logs")).rows)).not.toContain("rotated-strong-fixture");
    expect((await accounts.PATCH(req(`accounts?atelier=alpha&account=${first.id}`, "PATCH", { status: "inactive" }))).status).toBe(409);
    expect((await accounts.PATCH(req(`accounts?atelier=alpha&account=${first.id}`, "PATCH", { role: "atelier_personnel" }))).status).toBe(409);

    const beta = fixtures.entries.get("beta")!;
    const promoted = await accounts.PATCH(req(`accounts?atelier=alpha&account=${staff.id}`, "PATCH", { role: "admin" }));
    expect(promoted.status).toBe(200);
    expect((await promoted.json()).account).toMatchObject({role:"admin", status:"inactive"});
    expect(() => parseAccountPatch({role: "platform_admin"})).toThrow();
    expect(readPlatformConfig({...base, PLATFORM_ADOPT_LEGACY:"true"})?.workspaces[0]).toMatchObject({id:"legacy", legacy:true, database:"legacy", role:"legacy_role"});
    beta.identity = { database: "legacy", role: "legacy_role", workspace: "beta", restricted: false };
    expect((await accounts.GET(req("accounts?atelier=beta"))).status).toBe(503);
  });
});

describe("workspace migration guard", () => {
  const identity = { database: "alpha", role: "alpha_role", workspace: "alpha", restricted: true };
  const env = { ATELIER_WORKSPACE_ID: "alpha", DATABASE_URL: workspaceUrl("alpha") };
  function client(bound: boolean, stamps: unknown[] = [identity]) {
    return { query: async (sql: string) => ({ rows: sql.includes("to_regclass") ? [{ bound }] : stamps }) };
  }
  it("only bypasses demonstration seeds for a bound and verified isolated database", async () => {
    await expect(requiresWorkspaceBootstrap(client(true), "postgres", env)).resolves.toBe(true);
    await expect(requiresWorkspaceBootstrap(client(false), "postgres", {})).resolves.toBe(false);
    await expect(requiresWorkspaceBootstrap(client(true), "postgres", {})).rejects.toThrow("migration refused");
    await expect(requiresWorkspaceBootstrap(client(false), "postgres", env)).rejects.toThrow("migration refused");
    await expect(requiresWorkspaceBootstrap(client(true, [{ ...identity, restricted: false }]), "postgres", env)).rejects.toThrow("migration refused");
    await expect(requiresWorkspaceBootstrap(client(true, [{ ...identity, role: "legacy" }]), "postgres", env)).rejects.toThrow("migration refused");
    await expect(requiresWorkspaceBootstrap(client(true), "postgres", { ...env, ATELIER_WORKSPACE_ID: "beta" })).rejects.toThrow("migration refused");
    await expect(requiresWorkspaceBootstrap(null, "pglite", env)).rejects.toThrow("requires a bound PostgreSQL database");
    expect(() => readPlatformConfig({ ...base, ATELIER_WORKSPACE_ID: "alpha" })).toThrow();
  });
});
