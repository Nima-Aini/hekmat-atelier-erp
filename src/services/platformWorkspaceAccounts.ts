import { Pool, type PoolClient } from "pg";
import { matchesWorkspaceIdentity, WORKSPACE_IDENTITY_SQL } from "@/lib/workspaceBinding";
import { hashWorkspacePassword, PlatformError, UUID, type AccountPatch, type PlatformConfig, type Workspace } from "@/lib/platformAccounts";

type AccountView = { id: string; username: string; name: string; status: string; role: string | null; lastLoginAt: string | null };
async function verifyWorkspace(client: PoolClient, workspace: Workspace) {
  if (workspace.legacy) {
    const { rows } = await client.query(`SELECT current_database() AS database, current_user AS role,
      to_regclass('public.platform_workspace_binding') IS NULL AS unbound,
      NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls) AS restricted
      FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`);
    if (rows.length === 1 && rows[0].database === workspace.database && rows[0].role === workspace.role &&
        rows[0].unbound === true && rows[0].restricted === true) return;
    throw new PlatformError(503, "هویت پایگاه دادهٔ حکمت قابل تأیید نیست.");
  }
  const { rows } = await client.query(WORKSPACE_IDENTITY_SQL);
  if (!matchesWorkspaceIdentity(rows, workspace)) throw new PlatformError(503, "جداسازی پایگاه دادهٔ این آتلیه قابل تأیید نیست.");
}

async function usingWorkspace<T>(cfg: PlatformConfig, id: string, work: (c: PoolClient, workspace: Workspace) => Promise<T>) {
  const workspace = cfg.workspaces.find((x) => x.id === id);
  if (!workspace) throw new PlatformError(404, "آتلیه یافت نشد.");
  const pool = new Pool({ connectionString: workspace.databaseUrl, ssl: cfg.ssl ? { rejectUnauthorized: true } : false,
    max: 1, connectionTimeoutMillis: 2500, statement_timeout: 8000, options: "-c timezone=UTC -c search_path=pg_catalog,public" });
  pool.on("error", () => { /* An idle connection error must not log credential-bearing driver data. */ });
  try {
    const client = await pool.connect();
    try {
      await verifyWorkspace(client, workspace);
      return await work(client, workspace);
    } finally { client.release(); }
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    if (typeof error === "object" && error && "code" in error && error.code === "23505") throw new PlatformError(409, "این نام کاربری یا حساب قبلاً ثبت شده است.");
    throw new PlatformError(503, "اتصال یا عملیات حساب‌های آتلیه انجام نشد.");
  } finally { await pool.end(); }
}

const selectedColumns = `a.id, a.username, e.name, a.status, r.code AS role,
  CASE WHEN a.last_login_at IS NOT NULL THEN to_char(a.last_login_at,'YYYY-MM-DD"T"HH24:MI:SS"Z"') END AS "lastLoginAt"`;
const accountJoin = `FROM public.employee_accounts a JOIN public.employees e ON e.id=a.employee_id
  LEFT JOIN public.roles r ON r.id=a.role_id`;

export function listWorkspaceAccounts(cfg: PlatformConfig, workspaceId: string) {
  return usingWorkspace(cfg, workspaceId, async (client) => {
    const { rows } = await client.query<AccountView>(`SELECT ${selectedColumns} ${accountJoin} ORDER BY a.username ASC LIMIT 501`);
    return { accounts: rows.slice(0, 500), more: rows.length > 500 };
  });
}

async function mutateWorkspace<T>(client: PoolClient, work: () => Promise<T>) {
  await client.query("BEGIN");
  try {
    // Existing personnel writes use the same underlying records. Serialize authorization checks with those writes.
    await client.query("LOCK TABLE public.employee_accounts, public.employees IN SHARE ROW EXCLUSIVE MODE");
    const result = await work();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

async function audit(client: PoolClient, cfg: PlatformConfig, action: string, id: string, detail: Record<string, unknown>) {
  await client.query(`INSERT INTO public.audit_logs (action, entity_type, entity_id, user_id, user_name, details)
    VALUES ($1,'employee_account',$2,'platform_admin',$3,$4)`, [action, id, cfg.admin, JSON.stringify(detail)]);
}

export function editWorkspaceAccount(cfg: PlatformConfig, workspaceId: string, accountId: string, patch: AccountPatch) {
  if (!UUID.test(accountId)) throw new PlatformError(400, "شناسهٔ حساب نامعتبر است.");
  const hash = patch.password ? hashWorkspacePassword(patch.password) : null;
  return usingWorkspace(cfg, workspaceId, (client, workspace) => mutateWorkspace(client, async () => {
    const current = (await client.query<AccountView>(`SELECT ${selectedColumns} ${accountJoin} WHERE a.id=$1`, [accountId])).rows[0];
    if (!current) throw new PlatformError(404, "حساب کاربری در این آتلیه یافت نشد.");
    const roleChanged = patch.role !== undefined && patch.role !== current.role;
    if (workspace.legacy && roleChanged) throw new PlatformError(409, "تغییر نقش حساب‌های قدیمی از پنل پرسنل انجام می‌شود.");
    if (current.role === "admin" && current.status === "active" && (patch.status === "inactive" || (roleChanged && patch.role !== "admin"))) {
      const replacement = (await client.query(`SELECT 1 ${accountJoin}
        WHERE a.id<>$1 AND a.status='active' AND e.status='active' AND e.offboarding_stage='active' AND r.code='admin' LIMIT 1`, [accountId])).rows[0];
      if (!replacement) throw new PlatformError(409, "آخرین مدیر فعال آتلیه را نمی‌توان غیرفعال کرد.");
    }
    const usernameChanged = patch.username !== undefined && patch.username !== current.username;
    const statusChanged = patch.status !== undefined && patch.status !== current.status;
    if (!usernameChanged && !statusChanged && !hash && !roleChanged) return current;
    let roleId: string | null = null;
    if (roleChanged) {
      const { rows } = await client.query<{ id: string }>("SELECT id FROM public.roles WHERE code=$1", [patch.role]);
      if (rows.length !== 1) throw new PlatformError(503, "نقش انتخاب‌شده در این آتلیه آماده نیست.");
      roleId = rows[0].id;
    }
    await client.query(`UPDATE public.employee_accounts SET
      username=COALESCE($2,username), status=COALESCE($3,status),
      password_hash=COALESCE($4,password_hash), role_id=COALESCE($5::uuid,role_id), session_invalid_before=clock_timestamp(), updated_at=clock_timestamp()
      WHERE id=$1`, [accountId, patch.username ?? null, patch.status ?? null, hash, roleId]);
    if (roleChanged) await client.query("UPDATE public.employees SET role=$2 WHERE id=(SELECT employee_id FROM public.employee_accounts WHERE id=$1)", [accountId, patch.role]);
    await audit(client, cfg, "PLATFORM_ACCOUNT_UPDATED", accountId, { usernameChanged, statusChanged, roleChanged, credentialReset: Boolean(hash) });
    return (await client.query<AccountView>(`SELECT ${selectedColumns} ${accountJoin} WHERE a.id=$1`, [accountId])).rows[0]!;
  }));
}

export function initializeWorkspaceAdmin(cfg: PlatformConfig, workspaceId: string, input: { name: string; mobile: string; username: string; password: string; }) {
  const hash = hashWorkspacePassword(input.password);
  return usingWorkspace(cfg, workspaceId, (client, workspace) => mutateWorkspace(client, async () => {
    if (workspace.legacy) throw new PlatformError(409, "ایجاد مدیر اولیه برای آتلیهٔ قدیمی مجاز نیست.");
    // A prepared database is empty of real and sample business data. Never adopt a preexisting data set here.
    await client.query(`LOCK TABLE public.customers, public.studio_customers, public.projects, public.studio_projects,
      public.studio_contracts, public.studio_personnel, public.invoices, public.accounts, public.payments, public.expenses IN SHARE MODE`);
    const { rows } = await client.query<{ used: boolean }>(`SELECT
      EXISTS(SELECT 1 FROM public.employee_accounts) OR EXISTS(SELECT 1 FROM public.employees)
      OR EXISTS(SELECT 1 FROM public.customers) OR EXISTS(SELECT 1 FROM public.studio_customers)
      OR EXISTS(SELECT 1 FROM public.projects) OR EXISTS(SELECT 1 FROM public.studio_projects)
      OR EXISTS(SELECT 1 FROM public.studio_contracts) OR EXISTS(SELECT 1 FROM public.studio_personnel)
      OR EXISTS(SELECT 1 FROM public.invoices) OR EXISTS(SELECT 1 FROM public.accounts)
      OR EXISTS(SELECT 1 FROM public.payments) OR EXISTS(SELECT 1 FROM public.expenses) AS used`);
    if (rows[0]?.used !== false) throw new PlatformError(409, "این پایگاه داده خالی نیست؛ ایجاد مدیر اولیه متوقف شد.");
    const role = (await client.query<{ id: string }>("SELECT id FROM public.roles WHERE code='admin'")).rows[0];
    if (!role) throw new PlatformError(503, "مهاجرت‌های پایگاه دادهٔ آتلیه آماده نیست.");
    // Prevent seedDatabase() from inserting the legacy demonstration data when the tenant app starts.
    await client.query(`INSERT INTO public.system_settings (id,business_name,ai_enabled)
      VALUES ('main_config',$1,false) ON CONFLICT (id) DO NOTHING`, [workspace.label]);
    const employee = (await client.query<{ id: string }>(`INSERT INTO public.employees
      (code,name,mobile,cooperation_type,role,status,offboarding_stage)
      VALUES ('EMP-ADMIN-001',$1,$2,'employee','admin','active','active') RETURNING id`, [input.name, input.mobile])).rows[0];
    const account = (await client.query<{ id: string }>(`INSERT INTO public.employee_accounts
      (employee_id,username,password_hash,role_id,status) VALUES ($1,$2,$3,$4,'active') RETURNING id`,
      [employee.id, input.username, hash, role.id])).rows[0];
    await audit(client, cfg, "PLATFORM_WORKSPACE_ADMIN_INITIALIZED", account.id, { workspaceId: workspace.id });
    return { id: account.id, username: input.username, name: input.name, status: "active", role: "admin", lastLoginAt: null };
  }));
}

export function workspaceManagerReady(cfg: PlatformConfig, workspaceId: string) {
  return usingWorkspace(cfg, workspaceId, async client => {
    const { rows } = await client.query(`SELECT EXISTS(SELECT 1 ${accountJoin}
      WHERE a.status='active' AND e.status='active' AND e.offboarding_stage='active' AND r.code='admin') AS ready`);
    return rows[0]?.ready === true;
  });
}
