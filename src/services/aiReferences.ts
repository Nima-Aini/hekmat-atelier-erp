import { sql } from "drizzle-orm";
import { parseReportDateParam } from "@/lib/dateUtils";
import { db } from "@/db";
import { normalizeBusinessText } from "./aiBusinessReads";
import { ApiError, assertUuidWithMessage } from "@/lib/apiError";

const lookups = {
  customer: sql`SELECT s.id, c.name AS label, c.mobile AS reference FROM studio_customers s JOIN customers c ON c.id=s.customer_id`,
  coreCustomer: sql`SELECT id, name AS label, mobile AS reference FROM customers`,
  contract: sql`SELECT id, contract_number AS label, contract_number AS reference FROM studio_contracts`,
  reservation: sql`SELECT id, title AS label, mobile AS reference, customer_name, reserved_at FROM studio_reservations WHERE status NOT IN ('cancelled', 'converted')`,
  visit: sql`SELECT id, title AS label, mobile AS reference FROM studio_daily_visits WHERE status='active'`,
  personnel: sql`SELECT id, full_name AS label, mobile AS reference FROM studio_personnel`,
  equipment: sql`SELECT id, title AS label, serial_number AS reference FROM studio_equipment`,
  account: sql`SELECT id, name AS label, code AS reference FROM accounts WHERE status='active'`,
  project: sql`SELECT id, ''::text AS label, ''::text AS reference FROM projects`,
  studioProject: sql`SELECT id, title AS label, project_number AS reference FROM studio_projects WHERE archived_at IS NULL`,
  item: sql`SELECT id, title AS label, NULL::text AS reference FROM studio_contract_items`,
};
type Lookup = keyof typeof lookups;

type ReferenceMatch = { id: string; label: string; reference: string | null };
export class AmbiguousAIReference extends ApiError {
  constructor(public readonly kind: Lookup, public readonly matches: ReferenceMatch[], message: string) {
    super(409, message, "AI_RECORD_AMBIGUOUS");
  }
}

export async function findAIReferenceMatches(kind: Lookup, label: string, id: unknown, reference?: unknown, date?: string): Promise<ReferenceMatch[]> {
  if (id != null && id !== "") {
    if (typeof reference === "string" && reference.trim()) throw new ApiError(400, `برای ${label} فقط نام یا شناسه را بفرستید.`, "AI_RECORD_REFERENCE_CONFLICT");
    assertUuidWithMessage(id, `شناسه ${label} باید یک UUID معتبر باشد.`, "AI_RECORD_UUID_INVALID");
  } else if (typeof reference !== "string" || !reference.trim() || reference.trim().length > 200) {
    throw new ApiError(400, `برای ادامه، ${label} را با نام دقیق یا شماره ثبت‌شده مشخص کنید.`, "AI_RECORD_REFERENCE_REQUIRED");
  }
  const referenceText = typeof reference === "string" ? normalizeBusinessText(reference) : "";
  const from = date && kind === "reservation" ? parseReportDateParam(date) : null;
  const to = date && kind === "reservation" ? parseReportDateParam(date, true) : null;
  if (date && (!from || !to)) throw new ApiError(400, "تاریخ رزرو معتبر نیست.", "AI_RESERVATION_DATE_INVALID");
  const normalize = (column: ReturnType<typeof sql>) => sql`lower(trim(regexp_replace(translate(${column}, 'يىك۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩‌‍', 'ییک01234567890123456789  '), '[[:space:]]+', ' ', 'g')))`;
  const name = normalize(sql`label`);
  const ref = normalize(sql`reference`);
  const reservationName = kind === "reservation" ? normalize(sql`customer_name`) : null;
  const dateFilter = from && to ? sql`AND reserved_at >= ${from.toISOString()}::timestamp AND reserved_at <= ${to.toISOString()}::timestamp` : sql``;
  const phone = referenceText.replace(/[\s()-]/g, "").replace(/^(?:\+98|0098|98)(?=9\d{9}$)/, "0");
  const exact = sql`(${name}=lower(${referenceText}) OR ${ref}=lower(${referenceText})
    ${/^09\d{9}$/.test(phone) ? sql`OR regexp_replace(${ref}, '[^0-9+]', '', 'g') IN (${phone}, ${"+98" + phone.slice(1)}, ${"0098" + phone.slice(1)}, ${"98" + phone.slice(1)})` : sql``}
    ${reservationName ? sql`OR ${reservationName}=lower(${referenceText})` : sql``})`;
  const query = (match: ReturnType<typeof sql>) => db.execute(sql`SELECT id, label, reference FROM (${lookups[kind]}) AS records WHERE ${match} ${dateFilter} ORDER BY id LIMIT 8`);
  const initial = await query(typeof id === "string" && id ? sql`id=${id}::uuid` : exact);
  const allowPartial = ["customer", "coreCustomer", "contract", "reservation", "personnel", "equipment", "studioProject"].includes(kind);
  const rows = initial.rows.length || id || !allowPartial || referenceText.length < 2 || /^[-+() 0-9]+$/.test(referenceText)
    ? initial.rows : (await query(sql`(strpos(${name}, lower(${referenceText})) > 0
      ${reservationName ? sql`OR strpos(${reservationName}, lower(${referenceText})) > 0` : sql``})`)).rows;
  return rows.map(row => ({ id: String(row.id), label: String(row.label), reference: typeof row.reference === "string" ? row.reference : null }));
}

export async function resolveAIReference(kind: Lookup, label: string, id: unknown, reference?: unknown, date?: string) {
  const matches = await findAIReferenceMatches(kind, label, id, reference, date);
  if (!matches.length) throw new ApiError(404, `${label} در سوابق فعال سامانه پیدا نشد. نام یا شماره را بررسی کنید.`, "AI_RECORD_NOT_FOUND");
  if (matches.length > 1) throw new AmbiguousAIReference(kind, matches, `چند رکورد برای ${label} پیدا شد. شماره تماس یا کد رکورد موردنظر را مشخص کنید.`);
  return { id: matches[0].id, label: matches[0].label };
}
