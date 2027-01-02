import {accessState} from "../lib/offlineGrant";
import { certificate, wrap } from "@/lib/offlineTrust";
import { createPublicKey, createPrivateKey, randomUUID } from "node:crypto";
import { stat, open, readFile, realpath } from "node:fs/promises";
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
  type StructuredOfficialArchive,
  type StructuredOfficialDocument,
} from "@/lib/offlineFields";
import { seal, digest } from "@/lib/offlinePackage";
import { isIssuedContractStatus, issuedContractStatuses } from "@/lib/officialContract";

const issuedStatusesSql = issuedContractStatuses.map(status => `'${status}'`).join(",");

const forbidden = () =>
  new ApiError(403, "دسترسی خروجی آفلاین برای این حساب فعال نیست.");
const limit = () =>
  new ApiError(
    413,
    "ظرفیت بسته کافی نیست. بخش‌های کمتری انتخاب کنید، PDF را بردارید یا بازهٔ سریال کوچک‌تری بگیرید. هیچ رکوردی حذف نشد.",
  );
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
  const req = v as {
    modules: Module[];
    serials?: string;
    pdfs: boolean;
    structured?: true;
    password: string;
  };
  if (
    !req ||
    Object.keys(req).sort().join() !==
      "modules,password,pdfs" + (req.serials !== undefined ? ",serials" : "") +
      (req.structured !== undefined ? ",structured" : "") ||
    (req.serials !== undefined &&
      (typeof req.serials !== "string" ||
        !/^\d{4}-\d{4}$/.test(req.serials) ||
        req.serials.slice(0, 4) > req.serials.slice(5))) ||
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
  if (req.structured !== undefined && (req.structured !== true || req.pdfs ||
    !req.modules.includes("contracts") || !req.modules.includes("finance"))) {
    throw new ApiError(400, "برای نسخهٔ رسمی ساختاریافته، قراردادها و امور مالی را انتخاب کنید و PDF بایگانی را غیرفعال کنید.");
  }
  if (
    req.serials &&
    (!req.modules.includes("contracts") ||
      req.modules.some(
        (k) => !["contracts", "customers", "finance"].includes(k),
      ))
  )
    throw new ApiError(
      400,
      "برای بازهٔ سریال فقط قراردادها و در صورت نیاز مشتریان و مالی را انتخاب کنید.",
    );
  return req;
}

export async function collectStructuredOfficial(
  client: Pick<PoolClient, "query">,
  data: Data,
  budget: number,
  loadTemplate: () => Promise<[Buffer, Buffer]>,
): Promise<{ archive?: StructuredOfficialArchive; coverage: { included: number; missingSerial: number; missingSnapshot: number; missingTemplate: number } }> {
  const coverage = { included: 0, missingSerial: 0, missingSnapshot: 0, missingTemplate: 0 };
  const financialIds = new Set((data.finance ?? []).filter(row => row.kind === "contract").map(row => row.id));
  const eligible = (data.contracts ?? []).filter(row => isIssuedContractStatus(row.status ?? "") && financialIds.has(row.id));
  const allowed = new Map(eligible.filter(row => row.serial).map(row => [row.id, row.serial]));
  coverage.missingSerial = eligible.length - allowed.size;
  if (!allowed.size) return { coverage };
  const maxDocuments = 100;
  if (allowed.size > maxDocuments) throw limit();

  const ids = [...allowed.keys()];
  type DocumentRow = { id: string; serial: string; revision: string; snapshot: Record<string, string> | null; oversized: boolean | null; missing: boolean };
  const current = await client.query<DocumentRow>(`
    SELECT id, official_serial AS serial, 'current' AS revision,
      official_snapshot IS NULL AS missing,
      octet_length(official_snapshot::text) > 131072 AS oversized,
      CASE WHEN octet_length(official_snapshot::text) <= 131072 THEN official_snapshot END AS snapshot
    FROM studio_contracts WHERE id = ANY($1::uuid[]) AND status IN (${issuedStatusesSql}) ORDER BY id
  `, [ids]);
  if (current.rows.length !== ids.length) throw new ApiError(409, "نسخهٔ جاری یک قرارداد در دسترس نیست.");
  const history = await client.query<DocumentRow>(`
    SELECT entity_id AS id, details->>'serial' AS serial, id AS revision,
      false AS missing,
      octet_length((details->'nextSnapshot')::text) > 131072 AS oversized,
      CASE WHEN octet_length((details->'nextSnapshot')::text) <= 131072 THEN details->'nextSnapshot' END AS snapshot
    FROM audit_logs WHERE entity_type='studio_contract' AND action='ATELIER_OFFICIAL_PRESENTATION_CORRECTED'
      AND entity_id = ANY($1::uuid[]) AND details->>'schema'='atelier-official-revision-v1'
    ORDER BY created_at DESC, id DESC LIMIT $2
  `, [ids, maxDocuments - ids.length + 1]);
  if (current.rows.length + history.rows.length > maxDocuments) throw limit();
  const version = "fardis-v1";
  const documents: StructuredOfficialDocument[] = [];
  for (const row of [...current.rows, ...history.rows]) {
    if (!allowed.has(row.id) || !/^\d{4}$/.test(row.serial) ||
      (row.revision === "current" && row.serial !== allowed.get(row.id))) {
      throw new ApiError(409, "شماره، نسخه یا دادهٔ رسمی یک قرارداد برای بازتولید معتبر نیست.");
    }
    if (row.oversized) throw limit();
    if (row.snapshot === null && row.revision === "current" && row.missing) {
      coverage.missingSnapshot++;
      continue;
    }
    const snapshot = row.snapshot;
    const fields = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
      ? Object.entries(snapshot) : null;
    if (!snapshot || !fields?.length || fields.length > 100 || fields.some(([key, value]) =>
      !/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(key) || typeof value !== "string" || value.length > 8192) ||
      (snapshot.templateVersion && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(snapshot.templateVersion))) {
      throw new ApiError(409, "دادهٔ رسمی ثبت‌شده معتبر نیست.");
    }
    if (snapshot.templateVersion !== version) {
      coverage.missingTemplate++;
      continue;
    }
    const document = { contractId: row.id, revision: row.revision, serial: row.serial, values: snapshot };
    budget -= Buffer.byteLength(JSON.stringify(document)) + 1;
    if (budget <= 0) throw limit();
    documents.push(document);
  }
  if (!documents.length) return { coverage };
  let pages: [Buffer, Buffer];
  try {
    pages = await loadTemplate();
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== "OFFICIAL_TEMPLATE_UNAVAILABLE") throw error;
    coverage.missingTemplate += documents.length;
    return { coverage };
  }
  const [first, second] = pages;
  const page = (bytes: Buffer) => ({ sha256: digest(bytes), bytes: bytes.toString("base64") });
  const template: StructuredOfficialArchive["template"] = { version, pages: [page(first), page(second)] };
  if (Buffer.byteLength(JSON.stringify(template)) >= budget) throw limit();
  coverage.included = documents.length;
  return { archive: { template, documents }, coverage };
}
const projects =
  " FROM studio_contracts c JOIN studio_projects p ON p.id=c.studio_project_id ";
const scope = " ($1::uuid[] IS NULL OR p.project_id=ANY($1)) ";
const visible = ` c.status IN ('draft',${issuedStatusesSql}) `;
const queries: Record<Module, string> = {
  customers: `SELECT DISTINCT u.id,u.name title,u.mobile,u.phone,u.address,u.city,sc.notes ${projects}
 JOIN studio_customers sc ON sc.id=p.studio_customer_id JOIN customers u ON u.id=sc.customer_id WHERE ${scope} AND ${visible}`,
  contracts: `SELECT c.id,c.contract_number title,sc.customer_id "customerId",c.contract_date date,c.status,c.official_serial serial,
 c.program_date program,c.delivery_commitment_date delivery,c.execution_location location,c.notes,
 (SELECT string_agg(i.title || ' × ' || trim_scale(i.quantity)::text,'، ' ORDER BY i.position) FROM studio_contract_items i WHERE i.contract_id=c.id) services
 ${projects} JOIN studio_customers sc ON sc.id=p.studio_customer_id WHERE ${scope} AND ${visible}`,
  calendar: `SELECT c.id,p.title,c.program_date date,c.program_end_date "end",c.execution_location location,c.status
 ${projects} WHERE ${scope} AND c.status IN (${issuedStatusesSql}) AND c.program_date IS NOT NULL
 UNION ALL SELECT e.id,e.title,e.start_time,e.end_time,e.location,e.status FROM studio_calendar_events e
 JOIN studio_projects p ON p.id=e.studio_project_id WHERE ${scope} AND e.contract_id IS NULL AND (e.owner_employee_id IS NULL OR e.owner_employee_id=$2 OR $1 IS NULL)`,
  reservations: `SELECT r.id,r.title,r.reserved_at date,r.reserved_until "end",r.status,r.customer_name person,r.mobile
 FROM studio_reservations r WHERE r.status <> 'converted' AND ($1::boolean OR r.owner_employee_id=$2::uuid OR r.viewer_employee_ids @> jsonb_build_array($2::uuid::text)
 OR EXISTS(SELECT 1 FROM studio_personnel sp WHERE sp.employee_id=$2 AND (sp.id=r.assigned_personnel_id OR r.shared_personnel_ids @> jsonb_build_array(sp.id::text)))
 OR EXISTS(SELECT 1 FROM reservation_managers rm JOIN studio_personnel sp ON sp.id=rm.personnel_id WHERE rm.reservation_id=r.id AND sp.employee_id=$2 AND sp.status='active'))`,
  finance: `SELECT c.id,c.contract_number title,c.contract_date date,'contract' kind,c.total_amount amount,NULL::numeric paid,NULL::numeric balance,c.discount_amount discount,c.deposit_amount deposit,c.id "contractId",c.status,NULL::text method
 ${projects} WHERE ${scope} AND ${visible}
 UNION ALL SELECT i.id,i.invoice_number,i.invoice_date,'invoice',i.grand_total,i.paid_amount,i.balance_due,i.invoice_discount,NULL,c.id,i.status,NULL
 ${projects} JOIN studio_customers sc ON sc.id=p.studio_customer_id
 JOIN invoices i ON i.id=c.invoice_id AND i.customer_id=sc.customer_id AND i.project_id IS NOT DISTINCT FROM p.project_id
 WHERE ${scope} AND c.status IN (${issuedStatusesSql}) AND i.status IN ('issued','corrected')
 UNION ALL SELECT a.id,a.title,a.due_date,'installment',a.amount,COALESCE((
   SELECT SUM(x.amount) FROM studio_installment_allocations x
   JOIN studio_project_payments sp ON sp.id=x.studio_payment_id AND sp.financial_status='posted' AND sp.invoice_id=c.invoice_id
   JOIN payments pay ON pay.id=sp.payment_id AND pay.status='completed' AND pay.payment_type='customer_receipt'
   JOIN invoices inv ON inv.id=c.invoice_id AND pay.customer_id=inv.customer_id AND pay.invoice_id=inv.id WHERE x.installment_id=a.id),0),NULL,NULL,NULL,c.id,c.status,NULL
 ${projects} JOIN studio_installments a ON a.contract_id=c.id WHERE ${scope} AND c.status IN (${issuedStatusesSql})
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
  if (!actor || !enabledFor(actor.roleCode)) throw forbidden();
  if (process.env.HEKMAT_SLOT_ID && (!bound || await accessState({
    id:process.env.ATELIER_WORKSPACE_ID ?? "", slot:Number(process.env.HEKMAT_SLOT_ID),
    generation:process.env.HEKMAT_SLOT_GENERATION ?? "", fingerprint:process.env.HEKMAT_OFFLINE_FINGERPRINT ?? ""
  },Number(process.env.HEKMAT_OPERATOR_UID))!=="ready")) throw forbidden();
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
      if (i > 0 && process.env.HEKMAT_LEGACY_ACCEPTED !== "true") return [];
      if (
        process.env.HEKMAT_INSTALLER_DIR &&
        /^[a-f0-9]{64}$/.test(process.env["HEKMAT_SHA_" + i] || "")
      )
        return [
          { edition, url: "/api/atelier/offline/download?edition=" + edition, sha256: process.env["HEKMAT_SHA_" + i] },
        ];
      const url =
        process.env[
          [
            "HEKMAT_APPROVED_MODERN",
            "HEKMAT_APPROVED_LEGACY64",
            "HEKMAT_APPROVED_LEGACY32",
          ][i]
        ];
      if (
        (i > 0 && process.env.HEKMAT_LEGACY_ACCEPTED !== "true") ||
        !url ||
        !/^https:\/\//.test(url)
      )
        return [];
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
    if ((err as NodeJS.ErrnoException).code === "ENOENT")
      throw new ApiError(
        409,
        "هنوز سندی بایگانی نشده است. ابتدا یک قرارداد را تأیید کنید. اگر تازه تأیید کرده‌اید، حدود ۷ دقیقه بعد دوباره امتحان کنید یا اکنون بدون PDF خروجی بگیرید.",
      );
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
      ?.filter((c) => isIssuedContractStatus(c.status ?? "") && c.serial && contracts.has(c.id))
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
  // Historical revisions do not consume the current package's document allowance.
  if (issued.size > 100) throw limit();
  const revisions = new Map<string, string>();
  if (issued.size) {
    const { rows } = await client.query(
      `SELECT id,encode(sha256(convert_to(official_snapshot::text,'UTF8')),'hex') revision FROM studio_contracts WHERE id=ANY($1::uuid[]) AND status IN (${issuedStatusesSql})`,
      [[...issued.keys()]],
    );
    for (const row of rows) revisions.set(row.id, row.revision);
  }
  for (const doc of candidates) {
    if (!/^[a-f0-9]{64}$/.test(doc.sha256)) throw forbidden();
    if (
      doc.kind === "official" &&
      (!revisions.get(doc.id) || revisions.get(doc.id) !== doc.revision)
    )
      continue;
    if (docs.length >= 100) throw limit();
    const path = resolve(dir, doc.sha256 + ".pdf");
    if ((await realpath(path)) !== path) throw forbidden();
    const b = await bounded(path, Math.min(8388608, Math.floor(budget * 0.75)));
    if (digest(b) !== doc.sha256) throw forbidden();
    const bytes = b.toString("base64");
    budget -= bytes.length;
    docs.push({ kind: doc.kind, id: doc.id, sha256: doc.sha256, bytes });
  }
  if (
    [...issued.keys()].some(
      (id) => !docs.some((d) => d.kind === "official" && d.id === id),
    )
  )
    throw new ApiError(
      409,
      "برخی نسخه‌های رسمی هنوز بایگانی نشده‌اند. بعداً دوباره تلاش کنید یا بدون PDF خروجی بگیرید.",
    );
  return docs;
}
export async function collect(
  client: PoolClient,
  actor: EmployeeContext,
  selected: Module[],
  time: string,
  serials?: string,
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
    let sql = queries[k];
    if (serials) {
      // Apply the contract ACL independently of the grants on customer and finance rows.
      const contractIds = admin
        ? null
        : assignments
            .filter((a) =>
              hasScopedAtelierPermission(
                actor.permissions,
                grants.contracts!,
                a.permission_set || {},
              ),
            )
            .map((a) => a.project_id);
      const dossiers =
        "SELECT c.id,sc.customer_id " +
        projects +
        ` JOIN studio_customers sc ON sc.id=p.studio_customer_id WHERE c.status IN (${issuedStatusesSql}) AND c.official_serial BETWEEN $2 AND $3 AND ($4::uuid[] IS NULL OR p.project_id=ANY($4))`;
      params.push(...serials.split("-"), contractIds);
      if (k === "customers") sql += " AND c.id IN (SELECT id FROM dossier)";
      const where =
        k === "finance"
          ? 'WHERE "contractId" IN (SELECT id FROM dossier)'
          : k === "contracts"
            ? "WHERE id IN (SELECT id FROM dossier)"
            : "";
      sql =
        "WITH dossier AS (" +
        dossiers +
        ") SELECT * FROM (" +
        sql +
        ") scoped " +
        where;
    }
    await client.query(
      "DECLARE offline_rows NO SCROLL CURSOR FOR " + sql,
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
  if (serials && !data.contracts?.length)
    throw new ApiError(422, "قرارداد مجازی در این بازه پیدا نشد.");
  // Include row visibility independently of the selected serial range.
  const bindings = admin
    ? []
    : (
        await client.query(
          `
    SELECT
    md5(string_agg(p.id::text||p.project_id::text||p.studio_customer_id::text,',' ORDER BY p.id)) projects,
    (SELECT md5(string_agg(c.id::text||c.studio_project_id::text,',' ORDER BY c.id)) FROM studio_contracts c) contracts,
    (SELECT md5(string_agg(e.id::text||coalesce(e.owner_employee_id::text,'')||coalesce(e.studio_project_id::text,''),',' ORDER BY e.id)) FROM studio_calendar_events e) events,
    (SELECT md5(string_agg(v.id::text,',' ORDER BY v.id)) FROM (${queries.reservations}) v) reservations
    FROM studio_projects p WHERE p.project_id=ANY($3::uuid[])`,
          [
            actor.permissions.has("studio.reservations.view_all"),
            actor.employeeId,
            assignments.map((a) => a.project_id),
          ],
        )
      ).rows;
  const access = digest(
    Buffer.from(
      JSON.stringify([
        [...actor.permissions].sort(),
        assignments.map((a) => JSON.stringify(a)).sort(),
        bindings,
        process.env.HEKMAT_ACCESS_EPOCH || "1",
      ]),
    ),
  );
  return { data, count, bytes, access };
}
async function slotMaterial(path:string) {
  const slot = process.env.HEKMAT_SLOT_ID;
  if (!slot) return null;
  const meta = await stat(path);
  if (!/^[12]$/.test(slot) || path !== "/var/lib/hekmat-atelier-live/slots/"+slot+"/offline.json" ||
      !meta.isFile() || meta.uid !== Number(process.env.HEKMAT_OPERATOR_UID) ||
      meta.gid !== process.getgid?.() || (meta.mode & 0o777) !== 0o640 || meta.size > 4096 ||
      (await realpath(path)) !== path) throw forbidden();
  const item = JSON.parse(await readFile(path,"utf8"));
  if (item.id !== process.env.ATELIER_WORKSPACE_ID || item.fingerprint !== process.env.HEKMAT_OFFLINE_FINGERPRINT) throw forbidden();
  return {pem:Buffer.from(item.pem), cert:Buffer.from(item.cert,"base64")};
}

export async function verifiedSigner(path: string) {
  const material = await slotMaterial(path);
  const invalid = () => new ApiError(503, "تنظیمات امضای عملیاتی تأیید نشد.");
  const meta = await stat(path);
  if (
    !meta.isFile() ||
    meta.size > 4096 ||
    (!material && (meta.mode & 0o077)) ||
    (await realpath(path)) !== path ||
    path.startsWith(process.cwd() + "/")
  )
    throw invalid();
  const key = createPrivateKey(material?.pem ?? await readFile(path));
  const fingerprint = digest(
    createPublicKey(key).export({ format: "der", type: "spki" }),
  );
  if (
    key.asymmetricKeyType !== "ed25519" ||
    fingerprint !== process.env.HEKMAT_OFFLINE_FINGERPRINT ||
    fingerprint ===
      "6dab5520d81e909d33ee17034b3ec56ea29107e6d4d46e39b30c9e6eff5ee604"
  )
    throw invalid();
  return key;
}
let busy = false;
export async function makeExport(input: ReturnType<typeof parseExport>) {
  if (busy) throw new ApiError(429, "ساخت یک بسته در حال انجام است.");
  busy = true;
  try {
    let approvedPermissions: string[] = [];
    const { snapshot, coverage } = await readOnly(async (client) => {
      const { actor, atelier, atelierName } = await authorized(client);
      approvedPermissions = [...actor.permissions].sort();
      const time = (
        await client.query("SELECT transaction_timestamp() AS ts")
      ).rows[0].ts.toISOString();
      const { data, bytes, access } = await collect(
        client,
        actor,
        input.modules,
        time,
        input.serials,
      );
      const reports =
        input.modules.includes("finance") &&
        hasAtelierPermission(actor.permissions, "studio.finance.reports");
      const pdfs = input.pdfs
        ? await archive(
            client,
            atelier,
            actor.employeeId,
            data,
            !input.serials && reports && actor.permissions.has("*"),
            20 * 1024 * 1024 - bytes,
          )
        : [];
      const base = {
        access,
        version: 1 as const,
        id: randomUUID(),
        atelier,
        atelierName,
        user: actor.employeeId,
        userName: actor.employeeName,
        time,
        ...(input.serials ? { serials: input.serials } : {}),
        scope: input.modules,
        reports,
        data,
        pdfs,
      };
      if (!input.structured) return { snapshot: { ...base, reader: 1 as const }, coverage: undefined };
      const { readOfficialTemplate } = await import("./studio/officialTemplate");
      const { archive: officialDocuments, coverage } = await collectStructuredOfficial(client, data, 20 * 1024 * 1024 - bytes,
        () => readOfficialTemplate(drizzle(client)));
      return {
        snapshot: officialDocuments ? { ...base, reader: 2 as const, officialDocuments } : { ...base, reader: 1 as const },
        coverage,
      };
    });
    const keyFile = process.env.HEKMAT_OFFLINE_SIGNING_KEY_FILE;
    if (!keyFile) throw new ApiError(503, "کلید امضای خروجی تنظیم نشده است.");
    const signer = await verifiedSigner(keyFile);
    const root = createPublicKey(
      await readFile(process.env.HEKMAT_ROOT_PUBLIC_FILE!),
    );
    const cert = (await slotMaterial(keyFile))?.cert ?? await readFile(process.env.HEKMAT_TENANT_CERT!);
    const identity = certificate(cert, root);
    if (
      identity.atelier !== snapshot.atelier ||
      identity.tenant !== process.env.HEKMAT_OFFLINE_FINGERPRINT
    )
      throw forbidden();
    const result = wrap(cert, await seal(snapshot, input.password, signer));
    // A revocation during collection or password derivation must prevent delivery.
    await readOnly(async client => {
      const current = await authorized(client);
      if (current.actor.employeeId !== snapshot.user || current.atelier !== snapshot.atelier ||
          JSON.stringify([...current.actor.permissions].sort()) !== JSON.stringify(approvedPermissions))
        throw forbidden();
    });
    await pool.query(
      "INSERT INTO audit_logs(action,entity_type,entity_id,actor_employee_id,details) VALUES('OFFLINE_EXPORT','offline_package',$1,$2,$3::jsonb)",
      [
        snapshot.id,
        snapshot.user,
        JSON.stringify({
          modules: snapshot.scope,
          pdfCount: snapshot.pdfs.length,
          ...(snapshot.reader === 2 ? { officialCount: snapshot.officialDocuments.documents.length } : {}),
          ...(coverage ? { officialCoverage: coverage } : {}),
        }),
      ],
    );
    return { result, id: snapshot.id, time: snapshot.time, coverage };
  } finally {
    busy = false;
  }
}
