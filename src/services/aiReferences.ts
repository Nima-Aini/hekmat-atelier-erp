import { sql } from "drizzle-orm";
import { db } from "@/db";
import { ApiError, assertUuidWithMessage } from "@/lib/apiError";

const lookups = {
  customer: sql`SELECT s.id, c.name AS label, c.mobile AS reference FROM studio_customers s JOIN customers c ON c.id=s.customer_id`,
  coreCustomer: sql`SELECT id, name AS label, mobile AS reference FROM customers`,
  contract: sql`SELECT id, contract_number AS label, contract_number AS reference FROM studio_contracts`,
  reservation: sql`SELECT id, title AS label, mobile AS reference FROM studio_reservations WHERE status <> 'cancelled'`,
  visit: sql`SELECT id, title AS label, mobile AS reference FROM studio_daily_visits WHERE status='active'`,
  personnel: sql`SELECT id, full_name AS label, mobile AS reference FROM studio_personnel`,
  equipment: sql`SELECT id, title AS label, serial_number AS reference FROM studio_equipment`,
  account: sql`SELECT id, name AS label, code AS reference FROM accounts WHERE status='active'`,
  project: sql`SELECT id, ''::text AS label, ''::text AS reference FROM projects`,
  studioProject: sql`SELECT id, title AS label, project_number AS reference FROM studio_projects WHERE archived_at IS NULL`,
  item: sql`SELECT id, title AS label, NULL::text AS reference FROM studio_contract_items`,
};
type Lookup = keyof typeof lookups;

export async function resolveAIReference(kind: Lookup, label: string, id: unknown, reference?: unknown) {
  if (id != null && id !== "") {
    if (typeof reference === "string" && reference.trim()) throw new ApiError(400, `برای ${label} فقط نام یا شناسه را بفرستید.`, "AI_RECORD_REFERENCE_CONFLICT");
    assertUuidWithMessage(id, `شناسه ${label} باید یک UUID معتبر باشد.`, "AI_RECORD_UUID_INVALID");
  } else if (typeof reference !== "string" || !reference.trim() || reference.trim().length > 200) {
    throw new ApiError(400, `برای ادامه، ${label} را با نام دقیق یا شماره ثبت‌شده مشخص کنید.`, "AI_RECORD_REFERENCE_REQUIRED");
  }
  const match = typeof id === "string" && id
    ? sql`id=${id}::uuid`
    : sql`(lower(trim(label))=lower(${String(reference).trim()}) OR lower(trim(reference))=lower(${String(reference).trim()}))`;
  const { rows } = await db.execute(sql`SELECT id, label FROM (${lookups[kind]}) AS records WHERE ${match} LIMIT 2`);
  if (rows.length !== 1) {
    throw new ApiError(rows.length ? 409 : 404, rows.length
      ? `چند رکورد برای ${label} پیدا شد. نام یا شماره دقیق‌تری وارد کنید.`
      : `${label} در سوابق فعال سامانه پیدا نشد. نام یا شماره را بررسی کنید.`,
    rows.length ? "AI_RECORD_AMBIGUOUS" : "AI_RECORD_NOT_FOUND");
  }
  return { id: String(rows[0].id), label: String(rows[0].label) };
}
