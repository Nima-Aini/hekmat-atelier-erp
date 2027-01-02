import { sql } from "drizzle-orm";
import { db } from "@/db";
import { ApiError } from "@/lib/apiError";
import type { BusinessRead, BusinessResult } from "@/lib/aiBusinessContract";
import { formatDateRangeJalali, formatMoney, formatNumber, getEndOfDayJalali, getStartOfDayJalali } from "@/lib/dateUtils";
import { canAccessPermission, type EmployeeContext } from "./access";
import { getFinalCalendar } from "./studio/finalInsights";

type ManagementRead = Extract<BusinessRead, {kind: "management"}>;
type Range = { start: Date; end: Date };

export async function readManagementReport(actor: EmployeeContext, read: ManagementRead, projectIds: string[] | null, range: Range, page: number): Promise<BusinessResult> {
  const permissions = { retention: "studio.customers.view", equipment: "studio.equipment.view", staffing: "studio.personnel.view", calendar: "studio.calendar.view", pricing: "studio.finance.reports" };
  if (projectIds || !actor.permissions.has("*") || !await canAccessPermission(actor, permissions[read.report])) {
    throw new ApiError(403, "این گزارش به دسترسی سراسری بخش نیاز دارد.");
  }
  const { start, end } = range;
  const from = start.toISOString();
  const to = end.toISOString();
  const size = 25;
  const result = (source: string, columns: string[], rows: string[][], reply: string, metrics?: BusinessResult["metrics"]): BusinessResult => ({
    asOf: new Date().toISOString(), period: formatDateRangeJalali(start, end), reply, source, metrics,
    table: { read, columns, rows: rows.slice((page - 1) * size, page * size), total: rows.length, nextPage: rows.length > page * size ? page + 1 : undefined },
  });
  if (read.report === "pricing") {
    const { rows } = await db.execute(sql`
      SELECT i.title, count(DISTINCT r.id)::int AS contracts, sum(i.quantity)::text AS units,
        round(sum(i.quantity*i.unit_price)/nullif(sum(i.quantity),0),2)::text AS average_price
      FROM studio_contract_items i JOIN studio_contracts r ON r.id=i.contract_id
      WHERE r.approved_at BETWEEN (${from}::timestamptz AT TIME ZONE 'UTC') AND (${to}::timestamptz AT TIME ZONE 'UTC')
        AND r.status IN ('signed','in_progress','completed')
      GROUP BY i.title ORDER BY count(DISTINCT r.id) DESC, i.title`);
    return result("فراوانی و قیمت آیتم‌های قرارداد", ["عنوان آیتم", "تعداد قرارداد", "جمع تعداد", "میانگین وزنی قیمت واحد"],
      rows.map(row => [String(row.title), formatNumber(Number(row.contracts)), formatNumber(Number(row.units)),
        row.average_price === null ? "—" : formatMoney(String(row.average_price))]),
      "میانگین بر اساس قیمت واحد پیش از تخفیف کل قرارداد است. پیشنهاد بررسی: آیتم‌های پرتکرار را برای بازبینی قیمت و هزینه بررسی کنید.");
  }
  if (read.report === "retention") {
    const { rows } = await db.execute(sql`
      SELECT c.name, count(*)::int AS contracts, sum(r.total_amount)::text AS contract_value
      FROM studio_contracts r JOIN studio_projects p ON p.id=r.studio_project_id
      JOIN studio_customers s ON s.id=p.studio_customer_id JOIN customers c ON c.id=s.customer_id
      WHERE r.approved_at BETWEEN (${from}::timestamptz AT TIME ZONE 'UTC') AND (${to}::timestamptz AT TIME ZONE 'UTC')
        AND r.status IN ('signed','in_progress','completed')
      GROUP BY c.id, c.name ORDER BY sum(r.total_amount) DESC, c.name`);
    const repeated = rows.filter(row => Number(row.contracts) > 1).length;
    return result("پرونده مشتریان و قراردادهای تأییدشده", ["مشتری", "قرارداد تأییدشده", "ارزش قراردادی"],
      rows.map(row => [String(row.name), formatNumber(Number(row.contracts)), formatMoney(String(row.contract_value))]),
      "مشتری تکراری در این گزارش بیش از یک قرارداد تأییدشده در بازه دارد. ارزش قراردادها از ثبت وصول جداست.",
      [{ label: "مشتریان دارای قرارداد", value: formatNumber(rows.length) }, { label: "مشتریان تکراری", value: formatNumber(repeated) }]);
  }
  if (read.report === "equipment") {
    const { rows } = await db.execute(sql`
      SELECT e.title, e.current_health_status, e.location_type, count(r.id)::int AS bookings,
        coalesce(sum(extract(epoch from least(r.reserved_to,${to}::timestamptz AT TIME ZONE 'UTC')
           - greatest(r.reserved_from,${from}::timestamptz AT TIME ZONE 'UTC'))/60) FILTER (WHERE r.id IS NOT NULL),0)::int AS minutes
      FROM studio_equipment e LEFT JOIN equipment_reservations r
        ON r.equipment_id=e.id AND r.status IN ('reserved','checked_out','returned_safe','damaged')
        AND r.reserved_from < ${to}::timestamptz AT TIME ZONE 'UTC' AND r.reserved_to > ${from}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY e.id ORDER BY minutes DESC, e.title`);
    const health: Record<string, string> = { healthy: "سالم", needs_service: "نیازمند سرویس", damaged: "آسیب‌دیده", retired: "خارج از چرخه" };
    return result("آفیش و وضعیت تجهیزات", ["تجهیز", "آفیش", "دقیقه برنامه‌ریزی‌شده", "وضعیت فعلی"],
      rows.map(row => [String(row.title), formatNumber(Number(row.bookings)), formatNumber(Number(row.minutes)),
        row.location_type === "maintenance" ? "در تعمیر" : health[String(row.current_health_status)] ?? "ثبت‌شده"]),
      "مدت از بازه‌های آفیش ثبت‌شده محاسبه شده است. وضعیت تجهیز مربوط به زمان تهیه گزارش است.");
  }
  if (read.report === "staffing") {
    const wages = await canAccessPermission(actor, "studio.personnel.finance.view");
    const { rows } = await db.execute(sql`
      SELECT p.full_name, count(a.id)::int AS assignments,
        coalesce(sum(extract(epoch from least(a.ends_at,${to}::timestamptz AT TIME ZONE 'UTC')
          - greatest(a.starts_at,${from}::timestamptz AT TIME ZONE 'UTC'))/60) FILTER (WHERE a.id IS NOT NULL),0)::int AS minutes
        ${wages ? sql`,(SELECT coalesce(sum(w.total_calculated),0)::text FROM personnel_salary_records w
            WHERE w.personnel_id=p.id AND w.voided_at IS NULL
              AND w.created_at BETWEEN (${from}::timestamptz AT TIME ZONE 'UTC') AND (${to}::timestamptz AT TIME ZONE 'UTC')) AS wages` : sql``}
      FROM studio_personnel p LEFT JOIN studio_planning_personnel a
        ON a.personnel_id=p.id AND a.status='active'
        AND a.starts_at < ${to}::timestamptz AT TIME ZONE 'UTC' AND a.ends_at > ${from}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY p.id ORDER BY minutes DESC, p.full_name`);
    return result("برنامه‌ریزی پرسنل و دستمزد", ["پرسنل", "تخصیص فعال", "دقیقه برنامه‌ریزی‌شده", ...(wages ? ["دستمزد ثبت‌شده"] : [])],
      rows.map(row => [String(row.full_name), formatNumber(Number(row.assignments)), formatNumber(Number(row.minutes)),
        ...(wages ? [formatMoney(String(row.wages))] : [])]),
      "مدت از تخصیص‌های فعال برنامه‌ریزی محاسبه شده است. ساعات واقعی کار و بهره‌وری در این داده‌ها ثبت نشده‌اند.");
  }
  const [calendar, reservations] = await Promise.all([
    getFinalCalendar(null, []),
    db.execute(sql`SELECT to_char(reserved_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tehran','YYYY-MM-DD') AS day,
      count(*)::int AS count FROM studio_reservations WHERE status NOT IN ('cancelled', 'converted')
      AND reserved_at BETWEEN (${from}::timestamptz AT TIME ZONE 'UTC') AND (${to}::timestamptz AT TIME ZONE 'UTC') GROUP BY day`),
  ]);
  const dates = new Map<string, { bookings: number; contracts: number }>();
  for (const row of reservations.rows) dates.set(String(row.day), { bookings: Number(row.count), contracts: 0 });
  for (const {date, count} of calendar.days) {
    const day = new Date(`${date}T12:00:00+03:30`);
    if (getEndOfDayJalali(day) < start || getStartOfDayJalali(day) > end) continue;
    dates.set(date, { bookings: dates.get(date)?.bookings ?? 0, contracts: count });
  }
  return result("تقویم قراردادها و برنامهٔ رزرو", ["روز", "رزرو", "قرارداد", "بار تقویم"],
    [...dates.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([day, counts]) => {
      const date = new Date(`${day}T12:00:00+03:30`);
      return [formatDateRangeJalali(date, date), formatNumber(counts.bookings), formatNumber(counts.contracts),
        counts.contracts >= calendar.thresholds.heavy ? "سنگین" : counts.contracts >= calendar.thresholds.medium ? "متوسط" : "سبک"];
    }), "بار تقویم بر اساس آستانهٔ قراردادهای تنظیمات است. ظرفیت آزاد به شیفت‌ها و منابع رزرو بستگی دارد.");
}
