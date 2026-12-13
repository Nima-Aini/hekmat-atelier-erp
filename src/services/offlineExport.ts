import { createPrivateKey, randomUUID } from "node:crypto";
import { open, readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import { activeDatabaseDriver, pool } from "@/db";
import { getEmployeeContext, type EmployeeContext } from "./access";
import { enabledFor } from "./offlineConfig";
import { ApiError } from "@/lib/apiError";
import {
  hasAtelierPermission,
  hasScopedAtelierPermission,
} from "@/lib/atelierPermissions";
import { atelierInstallmentState } from "@/lib/atelierInstallment";
import { requiresWorkspaceBootstrap } from "@/lib/workspaceBinding";
import {
  modules,
  type Module,
  type Row,
  type Data,
  type Pdf,
} from "@/lib/offlineFields";
import { seal, digest } from "@/lib/offlinePackage";

const forbidden = () =>
  new ApiError(403, "دسترسی خروجی آفلاین برای این حساب فعال نیست.");
const limit = () =>
  new ApiError(413, "خروجی بزرگ است. بخش‌های کمتری انتخاب کنید.");
const grants: Partial<Record<Module, string>> = {
  customers: "studio.customers.view",
  contracts: "studio.contract.view",
  calendar: "studio.calendar.view",
  finance: "studio.finance.view",
  reservations: "studio.reservations.view",
  services: "studio.view",
};
export function allowed(actor: EmployeeContext) {
  return (Object.keys(modules) as Module[]).filter(
    (k) =>
      actor.permissions.has("*") ||
      (!!grants[k] && hasAtelierPermission(actor.permissions, grants[k]!)),
  );
}
export function parseExport(v: unknown) {
  const req = v as { modules: Module[]; pdfs: boolean; password: string };
  if (
    !req ||
    Object.keys(req).sort().join() !== "modules,password,pdfs" ||
    typeof req.password !== "string" ||
    req.password.length < 12 ||
    Buffer.byteLength(req.password) > 256 ||
    typeof req.pdfs !== "boolean" ||
    !Array.isArray(req.modules) ||
    !req.modules.length ||
    req.modules.length > Object.keys(modules).length ||
    new Set(req.modules).size !== req.modules.length ||
    req.modules.some((k) => typeof k !== "string" || !Object.hasOwn(modules, k))
  )
    throw new ApiError(400, "بخش‌های انتخابی یا رمز بسته معتبر نیست.");
  return req;
}
const projects =
  " FROM studio_contracts c JOIN studio_projects p ON p.id=c.studio_project_id ";
const scope = " ($1::uuid[] IS NULL OR p.project_id=ANY($1)) ";
const visible = " c.status IN ('draft','signed') ";
const queries: Record<Module, string> = {
  customers: `SELECT DISTINCT u.id,u.name title,u.mobile,u.phone,u.address,u.city,sc.notes ${projects}
 JOIN studio_customers sc ON sc.id=p.studio_customer_id JOIN customers u ON u.id=sc.customer_id WHERE ${scope} AND ${visible}`,
  contracts: `SELECT c.id,c.contract_number title,sc.customer_id "customerId",c.contract_date date,c.status,c.official_serial serial,
 c.program_date program,c.delivery_commitment_date delivery,c.execution_location location,c.notes,
 (SELECT string_agg(i.title || ' × ' || trim_scale(i.quantity)::text,'، ' ORDER BY i.position) FROM studio_contract_items i WHERE i.contract_id=c.id) services
 ${projects} JOIN studio_customers sc ON sc.id=p.studio_customer_id WHERE ${scope} AND ${visible}`,
  calendar: `SELECT c.id,p.title,c.program_date date,c.program_end_date "end",c.execution_location location,c.status
 ${projects} WHERE ${scope} AND c.status='signed' AND c.program_date IS NOT NULL
 UNION ALL SELECT e.id,e.title,e.start_time,e.end_time,e.location,e.status FROM studio_calendar_events e
 JOIN studio_projects p ON p.id=e.studio_project_id WHERE ${scope} AND e.contract_id IS NULL AND (e.owner_employee_id IS NULL OR e.owner_employee_id=$2 OR $1 IS NULL)`,
  reservations: `SELECT r.id,r.title,r.reserved_at date,r.reserved_until "end",r.status,r.customer_name person,r.mobile
 FROM studio_reservations r WHERE $1::boolean OR r.owner_employee_id=$2::uuid OR r.viewer_employee_ids @> jsonb_build_array($2::uuid::text)
 OR EXISTS(SELECT 1 FROM studio_personnel sp WHERE sp.employee_id=$2 AND (sp.id=r.assigned_personnel_id OR r.shared_personnel_ids @> jsonb_build_array(sp.id::text)))
 OR EXISTS(SELECT 1 FROM reservation_managers rm JOIN studio_personnel sp ON sp.id=rm.personnel_id WHERE rm.reservation_id=r.id AND sp.employee_id=$2 AND sp.status='active')`,
  finance: `SELECT c.id,c.contract_number title,c.contract_date date,'contract' kind,c.total_amount amount,NULL::numeric paid,NULL::numeric balance,c.discount_amount discount,c.deposit_amount deposit,c.id "contractId",c.status,NULL::text method
 ${projects} WHERE ${scope} AND ${visible}
 UNION ALL SELECT i.id,i.invoice_number,i.invoice_date,'invoice',i.grand_total,i.paid_amount,i.balance_due,NULL,NULL,c.id,i.status,NULL
 ${projects} JOIN invoices i ON i.id=c.invoice_id AND i.project_id IS NOT DISTINCT FROM p.project_id WHERE ${scope} AND i.status='issued'
 UNION ALL SELECT a.id,a.title,a.due_date,'installment',a.amount,COALESCE((
   SELECT SUM(x.amount) FROM studio_installment_allocations x
   JOIN studio_project_payments sp ON sp.id=x.studio_payment_id AND sp.financial_status='posted' AND sp.invoice_id=c.invoice_id
   JOIN payments pay ON pay.id=sp.payment_id AND pay.status='completed' AND pay.payment_type='customer_receipt'
   JOIN invoices inv ON inv.id=c.invoice_id AND pay.customer_id=inv.customer_id AND pay.invoice_id=inv.id WHERE x.installment_id=a.id),0),NULL,NULL,NULL,c.id,c.status,NULL
 ${projects} JOIN studio_installments a ON a.contract_id=c.id WHERE ${scope} AND c.status='signed'
 UNION ALL SELECT t.id,COALESCE(t.title,t.payment_number),t.payment_date,CASE WHEN t.payment_type IN ('customer_receipt','manual_receipt') THEN 'payment' ELSE 'outflow' END,
 t.amount,NULL,NULL,NULL,NULL,c.id,t.status,t.payment_method FROM payments t LEFT JOIN studio_contracts c ON c.invoice_id=t.invoice_id
 LEFT JOIN studio_projects p ON p.id=c.studio_project_id WHERE t.status='completed' AND ($1 IS NULL OR (t.project_id=ANY($1) AND (c.id IS NULL OR p.project_id=t.project_id)))
 UNION ALL SELECT e.id,e.title,e.expense_date,'expense',e.amount,e.paid_amount,NULL,NULL,NULL,NULL,e.payment_status,NULL
 FROM expenses e WHERE e.status='posted' AND ($1 IS NULL OR e.project_id=ANY($1))`,
  personnel:
    "SELECT id,full_name title,primary_role role,status FROM studio_personnel",
  equipment:
    "SELECT id,title,category,current_health_status status FROM studio_equipment",
  bookings:
    'SELECT r.id,e.title,r.reserved_from date,r.reserved_to "end",r.status FROM equipment_reservations r JOIN studio_equipment e ON e.id=r.equipment_id',
  services: "SELECT id,name title,kind category FROM studio_catalog",
  visits:
    'SELECT id,title,visit_date date,customer_name person,status,customer_id "customerId",notes FROM studio_daily_visits',
  reminders:
    "SELECT id,notification_type title,scheduled_for date,status FROM studio_notifications WHERE archived_at IS NULL",
};
async function authorized(client: PoolClient) {
  const bound = await requiresWorkspaceBootstrap(client, activeDatabaseDriver);
  if (!bound) {
    const [stamp] = (
      await client.query(
        "SELECT current_database() AS name,current_user AS role",
      )
    ).rows;
    if (
      stamp.name !== process.env.HEKMAT_OFFLINE_LEGACY_DATABASE ||
      stamp.role !== process.env.HEKMAT_OFFLINE_LEGACY_ROLE
    )
      throw forbidden();
  }
  const actor = await getEmployeeContext(drizzle(client));
  if (!actor || !enabledFor(actor.employeeId)) throw forbidden();
  const [settings] = (
    await client.query(
      "SELECT business_name FROM system_settings WHERE id='main_config'",
    )
  ).rows;
  const atelier = bound
    ? "ws-" + process.env.ATELIER_WORKSPACE_ID!.trim()
    : "legacy";
  return {
    actor,
    atelier,
    atelierName: String(settings?.business_name || atelier),
  };
}
async function readOnly<T>(fn: (client: PoolClient) => Promise<T>) {
  if (
    activeDatabaseDriver !== "postgres" ||
    process.env.HEKMAT_OFFLINE_ENABLED !== "true"
  )
    throw forbidden();
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout='5s'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout='15s'");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
export function exportOptions() {
  return readOnly(async (client) => {
    const { actor, atelierName } = await authorized(client);
    const latest = (
      await client.query(
        "SELECT max(created_at) AS time FROM audit_logs WHERE actor_employee_id=$1 AND action='OFFLINE_EXPORT'",
        [actor.employeeId],
      )
    ).rows[0].time;
    const downloads = [
      "Windows10-11-x64",
      "Windows7-x64",
      "Windows7-x86",
    ].flatMap((edition, i) => {
      const url =
        process.env[
          [
            "HEKMAT_APPROVED_MODERN",
            "HEKMAT_APPROVED_LEGACY64",
            "HEKMAT_APPROVED_LEGACY32",
          ][i]
        ];
      if (!url || !/^https:\/\//.test(url)) return [];
      const parsed = new URL(url);
      if (
        parsed.username ||
        parsed.password ||
        parsed.search ||
        parsed.hash ||
        parsed.protocol !== "https:"
      )
        return [];
      return [{ edition, url: parsed.href }];
    });
    return {
      atelierName,
      userName: actor.employeeName,
      latest,
      downloads,
      modules: allowed(actor),
      pdfs: !!process.env.HEKMAT_OFFLINE_PDF_ARCHIVE,
    };
  });
}

async function archive(
  client: PoolClient,
  tenant: string,
  user: string,
  data: Data,
  reports: boolean,
  budget: number,
) {
  const docs: Pdf[] = [];
  const root = process.env.HEKMAT_OFFLINE_PDF_ARCHIVE;
  if (!root || !data.finance) return docs;
  const dir = resolve(root, tenant);
  // Only a trusted, operator-maintained, immutable archive can supply original bytes.
  const indexPath = resolve(dir, "issued.json");
  let original;
  try {
    original = await realpath(indexPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return docs;
    throw err;
  }
  if (original !== indexPath) throw forbidden();
  async function bounded(path: string, max: number) {
    const f = await open(path, "r");
    try {
      const meta = await f.stat();
      if (!meta.isFile() || meta.size > max) throw limit();
      const bytes = Buffer.alloc(meta.size);
      for (let pos = 0; pos < bytes.length;) {
        const part = await f.read(bytes, pos, bytes.length - pos, pos);
        if (!part.bytesRead) throw limit();
        pos += part.bytesRead;
      }
      return bytes;
    } finally {
      await f.close();
    }
  }
  const index = JSON.parse(
    (await bounded(original, 512 * 1024)).toString("utf8"),
  );
  const contracts = new Set(
    data.finance.filter((r) => r.kind === "contract").map((r) => r.id),
  );
  const invoices = new Set(
    data.finance.filter((r) => r.kind === "invoice").map((r) => r.id),
  );
  const issued = new Map(
    data.contracts
      ?.filter((c) => c.status === "signed" && c.serial && contracts.has(c.id))
      .map((c) => [c.id, c.serial]),
  );
  if (!Array.isArray(index) || index.length > 2000) throw limit();
  const candidates = index.filter(
    (doc) =>
      doc.atelier === tenant &&
      ((doc.kind === "official" &&
        issued.has(doc.id) &&
        issued.get(doc.id) === doc.serial) ||
        (doc.kind === "invoice" && invoices.has(doc.id)) ||
        (doc.kind === "report" && reports && doc.id === user)),
  );
  if (candidates.length > 100) throw limit();
  for (const doc of candidates) {
    if (!/^[a-f0-9]{64}$/.test(doc.sha256)) throw forbidden();
    if (doc.kind === "official") {
      const [record] = (
        await client.query(
          "SELECT official_snapshot::text AS content FROM studio_contracts WHERE id=$1",
          [doc.id],
        )
      ).rows;
      if (
        !record?.content ||
        digest(Buffer.from(record.content)) !== doc.revision
      )
        continue;
    }
    const path = resolve(dir, doc.sha256 + ".pdf");
    if ((await realpath(path)) !== path) throw forbidden();
    const b = await bounded(path, Math.min(8388608, Math.floor(budget * 0.75)));
    if (digest(b) !== doc.sha256) throw forbidden();
    const bytes = b.toString("base64");
    budget -= bytes.length;
    docs.push({ kind: doc.kind, id: doc.id, sha256: doc.sha256, bytes });
  }
  return docs;
}
export async function collect(
  client: PoolClient,
  actor: EmployeeContext,
  selected: Module[],
  time: string,
) {
  if (selected.some((k) => !allowed(actor).includes(k))) throw forbidden();
  const admin = actor.permissions.has("*");
  const assignments = admin
    ? []
    : (
        await client.query(
          "SELECT project_id,permission_set FROM employee_project_assignments WHERE employee_id=$1 AND status='active' LIMIT 10001",
          [actor.employeeId],
        )
      ).rows;
  if (assignments.length > 10000) throw limit();
  const data: Data = {};
  let count = 0,
    bytes = 0;
  const start = Date.now();
  for (const k of selected) {
    const ids = admin
      ? null
      : assignments
          .filter((a) =>
            hasScopedAtelierPermission(
              actor.permissions,
              grants[k]!,
              a.permission_set || {},
            ),
          )
          .map((a) => a.project_id);
    const params: unknown[] =
      k === "reservations"
        ? [
            admin || actor.permissions.has("studio.reservations.view_all"),
            actor.employeeId,
          ]
        : k === "calendar"
          ? [ids, actor.employeeId]
          : queries[k].includes("$1")
            ? [ids]
            : [];
    await client.query(
      "DECLARE offline_rows NO SCROLL CURSOR FOR " + queries[k],
      params,
    );
    const rows: Row[] = [];
    data[k] = rows;
    for (;;) {
      if (Date.now() - start > 12000) throw limit();
      const batch = await client.query("FETCH FORWARD 32 FROM offline_rows");
      if (!batch.rows.length) break;
      for (const record of batch.rows) {
        const row: Row = {};
        for (const [field, v] of Object.entries(record)) {
          if (v == null || (!admin && field === "notes")) continue;
          const s = v instanceof Date ? v.toISOString() : String(v);
          if (s.length > 8192) throw limit();
          row[field] = s;
        }
        if (row.kind === "installment") {
          const state = atelierInstallmentState(
            Number(row.amount),
            Number(row.paid),
            row.date,
            new Date(time),
          );
          row.status = state.status;
          row.balance = state.remainingAmount.toFixed(2);
        }
        if (
          ++count > 30000 ||
          (bytes += Buffer.byteLength(JSON.stringify(row)) + 1) >
            20 * 1024 * 1024
        )
          throw limit();
        rows.push(row);
      }
    }
    await client.query("CLOSE offline_rows");
  }
  return { data, count, bytes };
}
let busy = false;
export async function makeExport(input: ReturnType<typeof parseExport>) {
  if (busy) throw new ApiError(429, "ساخت یک بسته در حال انجام است.");
  busy = true;
  try {
    const snapshot = await readOnly(async (client) => {
      const { actor, atelier, atelierName } = await authorized(client);
      const time = (
        await client.query("SELECT transaction_timestamp() AS ts")
      ).rows[0].ts.toISOString();
      const { data, bytes } = await collect(client, actor, input.modules, time);
      const reports =
        input.modules.includes("finance") &&
        hasAtelierPermission(actor.permissions, "studio.finance.reports");
      const pdfs = input.pdfs
        ? await archive(
            client,
            atelier,
            actor.employeeId,
            data,
            reports && actor.permissions.has("*"),
            20 * 1024 * 1024 - bytes,
          )
        : [];
      return {
        version: 1 as const,
        reader: 1 as const,
        id: randomUUID(),
        atelier,
        atelierName,
        user: actor.employeeId,
        userName: actor.employeeName,
        time,
        scope: input.modules,
        reports,
        data,
        pdfs,
      };
    });
    const keyFile = process.env.HEKMAT_OFFLINE_SIGNING_KEY_FILE;
    if (!keyFile) throw new ApiError(503, "کلید امضای خروجی تنظیم نشده است.");
    const result = await seal(
      snapshot,
      input.password,
      createPrivateKey(await readFile(keyFile)),
    );
    await pool.query(
      "INSERT INTO audit_logs(action,entity_type,entity_id,actor_employee_id,details) VALUES('OFFLINE_EXPORT','offline_package',$1,$2,$3::jsonb)",
      [
        snapshot.id,
        snapshot.user,
        JSON.stringify({
          modules: snapshot.scope,
          pdfCount: snapshot.pdfs.length,
        }),
      ],
    );
    return { result, id: snapshot.id, time: snapshot.time };
  } finally {
    busy = false;
  }
}
