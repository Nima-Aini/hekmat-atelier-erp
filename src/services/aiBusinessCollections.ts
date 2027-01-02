import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import type { BusinessCollection, BusinessResult } from "@/lib/aiBusinessContract";
import { ApiError } from "@/lib/apiError";
import { formatDateRangeJalali, nextTehranBusinessWeek, formatNumber, getBusinessDateTimeParts, getEndOfDayJalali, getStartOfDayJalali, tehranDateTimeToUtc } from "@/lib/dateUtils";
import { canAccessPermission, getScopedProjectIds, type EmployeeContext } from "./access";
import { reservationScope } from "./studio/reservationAccess";

const labels = {
  contracts: { source: "قراردادها", permission: "studio.contract.view", columns: ["شماره قرارداد", "مشتری", "زمان برنامه", "وضعیت"] },
  reservations: { source: "رزروها", permission: "studio.reservations.view", columns: ["عنوان", "مشتری", "زمان رزرو", "وضعیت"] },
  personnel: { source: "پرسنل", permission: "studio.personnel.view", columns: ["نام", "وضعیت"] },
  equipment: { source: "تجهیزات", permission: "studio.equipment.view", columns: ["نام تجهیز", "وضعیت سلامت", "وضعیت استقرار"] },
};
const statuses: Record<string, string> = {
  draft: "پیش‌قرارداد", signed: "تأییدشده", in_progress: "در حال اجرا", completed: "تکمیل‌شده", cancelled: "لغوشده",
  pending: "در انتظار", active: "فعال", inactive: "غیرفعال", on_leave: "در مرخصی", healthy: "سالم",
  needs_service: "نیازمند سرویس", damaged: "معیوب", retired: "خارج از چرخه", in_studio: "در آتلیه",
  reserved: "رزروشده", on_set: "در محل اجرا", maintenance: "در تعمیر",
};
const status = (value: unknown) => statuses[String(value)] ?? "ثبت‌شده";
const time = (value: unknown) => {
  const date = value == null ? null : new Date(String(value));
  return date && !Number.isNaN(date.getTime()) ? new Intl.DateTimeFormat("fa-IR", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tehran" }).format(date) : "—";
};

export async function readAICollection(actor: EmployeeContext, read: { kind: BusinessCollection; count?: boolean; filter?: string }, projectIds: string[] | null, page: number, pageSize: number): Promise<BusinessResult> {
  const config = labels[read.kind];
  if (!await canAccessPermission(actor, config.permission, projectIds?.[0])) throw new ApiError(403, "دسترسی مشاهدهٔ این بخش را ندارید.");
  const now = new Date();
  const day = getBusinessDateTimeParts(now);
  const tomorrow = new Date(Date.UTC(day.year, day.month - 1, day.day + 1));
  const nextDay = tehranDateTimeToUtc({ year: tomorrow.getUTCFullYear(), month: tomorrow.getUTCMonth() + 1, day: tomorrow.getUTCDate() });
  const week = read.filter === "next_week" ? nextTehranBusinessWeek(now) : null;
  const dateFilter = (column: SQL) => {
    if (week) return sql` AND ${column} BETWEEN ${week.start.toISOString()}::timestamp AND ${week.end.toISOString()}::timestamp`;
    if (read.filter === "upcoming") return sql` AND ${column} >= ${now.toISOString()}::timestamp`;
    if (read.filter !== "today" && read.filter !== "tomorrow") return sql``;
    const date = read.filter === "today" ? now : nextDay;
    return sql` AND ${column} >= ${getStartOfDayJalali(date).toISOString()}::timestamp AND ${column} <= ${getEndOfDayJalali(date).toISOString()}::timestamp`;
  };
  let query: SQL;
  let cells: (row: Record<string, unknown>) => string[];
  if (read.kind === "contracts") {
    const ids = projectIds ?? await getScopedProjectIds([config.permission]);
    const scope = ids ? (ids.length ? sql` AND p.project_id IN (${sql.join(ids.map(id => sql`${id}::uuid`), sql`, `)})` : sql` AND false`) : sql``;
    const state = read.filter === "signed" ? sql` AND r.status IN ('signed','in_progress')`
      : read.filter === "cancelled" || read.filter === "draft" ? sql` AND r.status=${read.filter}` : sql``;
    query = sql`FROM studio_contracts r JOIN studio_projects p ON p.id=r.studio_project_id
      JOIN studio_customers s ON s.id=p.studio_customer_id JOIN customers c ON c.id=s.customer_id
      WHERE true ${scope} ${state} ${dateFilter(sql`r.program_date`)}`;
    const rows = await db.execute(sql`SELECT r.contract_number, c.name, r.program_date, r.status ${query}
      ORDER BY r.program_date NULLS LAST,r.id LIMIT ${read.count ? 0 : pageSize} OFFSET ${(page - 1) * pageSize}`);
    cells = row => [String(row.contract_number), String(row.name), time(row.program_date), status(row.status)];
    return result(query, rows.rows.map(cells));
  }
  if (read.kind === "reservations") {
    const scope = await reservationScope(actor);
    query = sql`FROM studio_reservations WHERE status NOT IN ('cancelled', 'converted') ${scope ? sql`AND ${scope}` : sql``} ${dateFilter(sql`reserved_at`)}`;
    const rows = await db.execute(sql`SELECT title,customer_name,reserved_at,status ${query} ORDER BY reserved_at,id LIMIT ${read.count ? 0 : pageSize} OFFSET ${(page - 1) * pageSize}`);
    return result(query, rows.rows.map(row => [String(row.title), String(row.customer_name), time(row.reserved_at), status(row.status)]));
  }
  if (!actor.permissions.has("*")) throw new ApiError(403, "مشاهدهٔ این فهرست سراسری با دستیار به دسترسی کامل مدیر نیاز دارد.");
  if (read.kind === "personnel") {
    query = sql`FROM studio_personnel ${read.filter === "active" ? sql`WHERE status='active'` : sql``}`;
    const rows = await db.execute(sql`SELECT full_name,status ${query} ORDER BY full_name,id LIMIT ${read.count ? 0 : pageSize} OFFSET ${(page - 1) * pageSize}`);
    return result(query, rows.rows.map(row => [String(row.full_name), status(row.status)]));
  }
  query = sql`FROM studio_equipment ${read.filter === "maintenance" ? sql`WHERE location_type='maintenance' OR current_health_status='needs_service'` : sql``}`;
  const rows = await db.execute(sql`SELECT title,current_health_status,location_type ${query} ORDER BY title,id LIMIT ${read.count ? 0 : pageSize} OFFSET ${(page - 1) * pageSize}`);
  return result(query, rows.rows.map(row => [String(row.title), status(row.current_health_status), status(row.location_type)]));

  async function result(from: SQL, rows: string[][]): Promise<BusinessResult> {
    const countResult = await db.execute(sql`SELECT count(*)::int AS total ${from}`);
    const total = Number(countResult.rows[0].total);
    const filter = ({ today: "امروز", tomorrow: "فردا", upcoming: "پیش رو", next_week: "هفتهٔ آینده", active: "فعال", signed: "فعال", draft: "پیش‌نویس", cancelled: "لغوشده", maintenance: "نیازمند رسیدگی" } as Record<string, string>)[read.filter ?? ""];
    return { reply: `${formatNumber(total)} رکورد در بخش ${config.source}${filter ? ` (${filter})` : ""} یافت شد.`,
      asOf: now.toISOString(), source: config.source, period: week ? formatDateRangeJalali(week.start,week.end) : undefined,
      table: read.count ? undefined : { read, total, columns: config.columns, rows, nextPage: total > page * pageSize ? page + 1 : undefined },
    };
  }
}
