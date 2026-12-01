import { and, eq, exists, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, studioCustomers, studioProjects } from "@/db/schema";
import { ApiError } from "@/lib/apiError";
import type { BusinessCollection, BusinessRead, BusinessResult } from "@/lib/aiBusinessContract";
import { formatDateRangeJalali, formatMoney, formatNumber, getBusinessDateTimeParts, getBusinessWeekday, getEndOfDayJalali, getJalaliMonthLength, getJalaliPresetRange, getStartOfDayJalali, gregorianToJalali, jalaliToGregorian, parseReportDateParam, tehranDateTimeToUtc, toLatinDigits } from "@/lib/dateUtils";
import { assertAIAdministrator, canAccessPermission, getScopedProjectIds, type EmployeeContext } from "./access";
import { getAtelierFinanceCenter } from "./studio/financeCenter";
import { readAICollection } from "./aiBusinessCollections";
import { listStudioCustomers } from "./studio/customerService";

export const normalizeBusinessText = (text: string) => toLatinDigits(text)
  .replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/[\u200c\u200d]/g, " ").replace(/\s+/g, " ").trim();

const customerWord = /مشتری/;
export function recognizeBusinessRead(message: string): BusinessRead | undefined {
  const text = normalizeBusinessText(message);
  if (!text || /ثبت کن|ایجاد کن|ویرایش کن|تغییر بده|اضافه کن|حذف کن|اصلاح کن|پرداخت کن/.test(text)) return;
  if (/مشتریان|مشتری ها|بدهکاران/.test(text) && /بدهکار|بدهی|مانده بده|مانده حساب/.test(text)) return { kind: "debtors" };
  if (customerWord.test(text) && /چند|تعداد|شمار/.test(text) && !/چندتا از|چند تا از|شماره|فعال|جدید|این ماه|امروز|دیروز|هفته|امسال/.test(text)) return { kind: "customer_count" };
  const search = text.match(/(?:جست[‌ ]?وجو|جستجو|پیدا)\s*(?:کن)?\s*(?:برای)?\s*(?:مشتری)(?:\s+(?:به نام|بنام|با نام))?\s+(.+?)\s*[؟?!.]*$/)
    ?? text.match(/مشتری\s+(?:به نام|بنام|با نام)\s+(.+?)(?:\s+(?:را|رو))?\s+(?:پیدا کن|جستجو کن)[؟?!.]*$/);
  if (search?.[1] && search[1].length <= 200) return { kind: "customers", search: search[1] };
  if (customerWord.test(text) && /(?:اسم|نام)\s+(?:همه\s*[ٔی]?\s*)?مشتری|فهرست|لیست|همه مشتری/.test(text)) return { kind: "customers" };
  const collection = [[/قرارداد/, "contracts"], [/رزرو/, "reservations"], [/پرسنل|کارکنان/, "personnel"], [/تجهیزات|تجهیز داریم/, "equipment"]] as const;
  const found = collection.find(([pattern]) => pattern.test(text))?.[1];
  if (found && /چند|شمار|تعداد|فهرست|لیست|نمایش|بگو|داریم/.test(text) &&
      !/بدهی|مانده|سود|حقوق|دستمزد|تعارض|تداخل|نیاز|تحلیل|گزارش مالی|خالی|آزاد/.test(text)) {
    const filter = found === "contracts" ? /لغو|ابطال/.test(text) ? "cancelled" : /پیش قرارداد|پیش‌نویس|پیش نویس/.test(text) ? "draft" :
      /فعال|تأیید|تایید/.test(text) ? "signed" : /امروز/.test(text) ? "today" : /فردا/.test(text) ? "tomorrow" : /آینده|نزدیک/.test(text) ? "upcoming" : undefined
      : found === "reservations" ? /امروز/.test(text) ? "today" : /فردا/.test(text) ? "tomorrow" : /آینده|نزدیک/.test(text) ? "upcoming" : undefined
      : found === "personnel" && /فعال/.test(text) ? "active" : found === "equipment" && /سرویس|تعمیر/.test(text) ? "maintenance" : undefined;
    return { kind: found, count: /چند|تعداد|شمار/.test(text), filter };
  }
  if (/وضعیت مالی|عملکرد مالی|گزارش مالی|جریان نقد|دریافتی|پرداختی|سودآوری|درآمد|هزینه ها/.test(text)) return { kind: "finance", period: text };
}

const months = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];
const presets = [
  ["سه ماه گذشته", "last_3_months"], ["3 ماه گذشته", "last_3_months"], ["ماه گذشته", "last_month"], ["ماه قبل", "last_month"],
  ["این هفته", "this_week"], ["این ماه", "this_month"], ["امسال", "this_year"],
];
export function resolveBusinessPeriod(question: string) {
  const text = normalizeBusinessText(question);
  const explicit = text.match(/از\s+(\d{4}[/-]\d{1,2}[/-]\d{1,2})\s+تا\s+(\d{4}[/-]\d{1,2}[/-]\d{1,2})/);
  if (explicit) {
    const start = parseReportDateParam(explicit[1]);
    const end = parseReportDateParam(explicit[2], true);
    if (!start || !end || start > end) throw new ApiError(400, "بازهٔ تاریخ را بررسی کنید.");
    return { start, end };
  }
  const now = new Date();
  const day = getBusinessDateTimeParts(now);
  const shift = (days: number) => {
    const utc = new Date(Date.UTC(day.year, day.month - 1, day.day + days));
    return tehranDateTimeToUtc({ year: utc.getUTCFullYear(), month: utc.getUTCMonth() + 1, day: utc.getUTCDate() });
  };
  if (/هفته گذشته|هفته قبل/.test(text)) {
    const fromSaturday = (getBusinessWeekday(now) + 1) % 7;
    return { start: shift(-7 - fromSaturday), end: getEndOfDayJalali(shift(-1 - fromSaturday)) };
  }
  for (const [phrase, preset] of presets) if (text.includes(phrase)) return getJalaliPresetRange(preset)!;
  const relativeDay = /دیروز/.test(text) ? -1 : /فردا/.test(text) ? 1 : /امروز/.test(text) ? 0 : null;
  if (relativeDay !== null) return { start: getStartOfDayJalali(shift(relativeDay)), end: getEndOfDayJalali(shift(relativeDay)) };
  const named = text.match(new RegExp(`(?:ماه\\s+)?(?<![\\p{L}])(${months.join("|")})(?![\\p{L}])(?:\\s*ماه)?(?:\\s+(1[34]\\d{2}))?`, "u"));
  if (named) {
    const month = months.indexOf(named[1]) + 1;
    const year = named[2] ? Number(named[2]) : gregorianToJalali(now).year;
    return { start: jalaliToGregorian({ year, month, day: 1 }), end: getEndOfDayJalali(jalaliToGregorian({ year, month, day: getJalaliMonthLength(year, month) })) };
  }
  if (/از .*تا|سال گذشته|ماه آینده|هفته آینده/.test(text)) throw new ApiError(400, "تاریخ شروع و پایان گزارش را مشخص کنید.");
  return getJalaliPresetRange("this_month")!;
}

const pageSize = 25;
const collections: BusinessCollection[] = ["contracts", "reservations", "personnel", "equipment"];
export function isBusinessCollection(kind: unknown): kind is BusinessCollection {
  return typeof kind === "string" && collections.some(collection => collection === kind);
}
export async function readBusinessInformation(actor: EmployeeContext, read: BusinessRead, projectIds: string[] | null, page = 1): Promise<BusinessResult> {
  assertAIAdministrator(actor);
  if (read.kind === "contracts" || read.kind === "reservations" || read.kind === "personnel" || read.kind === "equipment") {
    return readAICollection(actor, read, projectIds, page, pageSize);
  }
  const customerRead = read.kind === "customer_count" || read.kind === "customers";
  if (!await canAccessPermission(actor, customerRead ? "studio.customers.view" : "studio.finance.view", projectIds?.[0])) {
    throw new ApiError(403, "دسترسی مشاهدهٔ این اطلاعات را ندارید.");
  }
  if (!projectIds && !actor.permissions.has("*")) {
    projectIds = await getScopedProjectIds([customerRead ? "studio.customers.view" : "studio.finance.view"]);
  }
  const asOf = new Date().toISOString();
  if (read.kind === "customer_count") {
    const [row] = await db.select({ total: sql<number>`count(*)::int` }).from(studioCustomers)
      .innerJoin(customers, eq(customers.id, studioCustomers.customerId))
      .where(projectIds ? (projectIds.length ? exists(db.select({ one: sql`1` }).from(studioProjects)
        .where(and(eq(studioProjects.studioCustomerId, studioCustomers.id), inArray(studioProjects.projectId, projectIds)))) : sql`false`) : undefined);
    if (!row) throw new ApiError(503, "شمارش مشتریان در دسترس نبود.");
    return { reply: `${formatNumber(row.total)} مشتری در ${projectIds ? "محدودهٔ انتخابی" : "سامانه"} ثبت شده‌اند.`, source: "پرونده مشتریان", asOf };
  }
  if (read.kind === "customers") {
    const result = await listStudioCustomers({ search: read.search ? normalizeBusinessText(read.search) : undefined, normalizeSearch: true, page, pageSize, allowedCoreProjectIds: projectIds });
    const total = result.pagination.total;
    return { reply: total ? `${formatNumber(total)} پروندهٔ مشتری ${read.search ? "مطابق جست‌وجو پیدا شد" : "ثبت شده است"}.` : read.search ? "مشتری مطابق جست‌وجو پیدا نشد." : "در این محدوده مشتری ثبت نشده است.",
      source: "پرونده مشتریان", asOf,
      table: { read, total, columns: ["نام مشتری"], rows: result.customers.map(row => [row.name]), nextPage: page < result.pagination.totalPages ? page + 1 : undefined },
    };
  }
  if (read.kind === "debtors") {
    const finance = await getAtelierFinanceCenter(projectIds, !projectIds);
    const groups = new Map<string, { name: string; count: number; total: number; overdue: number; due?: Date }>();
    const dueDates = new Map(finance.receivables.map(row => [row.contractId, row.dueDate]));
    const today = getStartOfDayJalali();
    for (const item of finance.contractFinance) {
      if (!item.customerId || item.remainingAmount <= 0) continue;
      const group = groups.get(item.customerId) ?? { name: item.customerName ?? "پرونده مشتری", count: 0, total: 0, overdue: 0 };
      group.count++;
      group.total += item.remainingAmount;
      const due = dueDates.get(item.id);
      if (due) {
        const date = new Date(due);
        if (!group.due || date < group.due) group.due = date;
        if (date < today) group.overdue += item.remainingAmount;
      }
      groups.set(item.customerId, group);
    }
    const rows = [...groups.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "fa"));
    return { reply: `${formatNumber(rows.length)} مشتری ماندهٔ فاکتور قرارداد دارند.`, source: "مرکز مالی · فاکتور قرارداد", asOf,
      metrics: [{ label: "کل مانده فعلی", value: formatMoney(rows.reduce((sum, row) => sum + row.total, 0)) },
        { label: "مانده سررسیدگذشته", value: formatMoney(rows.reduce((sum, row) => sum + row.overdue, 0)) }],
      table: { read, total: rows.length, nextPage: page * pageSize < rows.length ? page + 1 : undefined, columns: ["نام مشتری", "قراردادهای دارای مانده", "مانده فعلی", "نزدیک‌ترین سررسید", "مانده سررسیدگذشته"],
        rows: rows.slice((page - 1) * pageSize, page * pageSize).map(row => [row.name, formatNumber(row.count), formatMoney(row.total), row.due ? formatDateRangeJalali(row.due, row.due) : "تعیین نشده", formatMoney(row.overdue)]) },
    };
  }
  if (read.kind !== "finance") throw new ApiError(400, "نوع گزارش معتبر نیست.");
  if (!await canAccessPermission(actor, "studio.finance.reports", projectIds?.[0])) throw new ApiError(403, "دسترسی مشاهدهٔ گزارش مالی را ندارید.");
  const canProfit = await canAccessPermission(actor, "studio.finance.profit_view", projectIds?.[0]);
  const range = resolveBusinessPeriod(read.period);
  const finance = await getAtelierFinanceCenter(projectIds, !projectIds, range);
  const totals = finance.reports.totals;
  return { reply: "عملکرد مالی در بازهٔ شمسی زیر از گزارش مرکز مالی محاسبه شد. دریافت و پرداخت بر اساس تاریخ تراکنش و هزینه بر اساس تاریخ ثبت هزینه است. شاخص‌های قرارداد به قراردادهای ایجادشده در بازه تعلق دارند و سود برآوردی با هزینه‌های تخصیص‌یافتهٔ همان قراردادها محاسبه می‌شود.",
    source: "مرکز مالی · گزارش‌ها", asOf, period: formatDateRangeJalali(range.start, range.end),
    metrics: [
      { label: "درآمد شناسایی‌شدهٔ قراردادها", value: formatMoney(totals.recognizedRevenue) },
      { label: "وجه دریافت‌شده", value: formatMoney(totals.collected) }, { label: "وجه پرداخت‌شده", value: formatMoney(totals.paid) },
      { label: "هزینه ثبت‌شده", value: formatMoney(totals.postedExpenses) },
      ...(canProfit ? [{ label: "سود برآوردی قراردادها", value: formatMoney(totals.estimatedContractProfit) }] : []),
      { label: "خالص جریان وجه نقد", value: formatMoney(totals.collected - totals.paid) },
      ...(!projectIds ? [{ label: "مانده حساب‌ها در زمان گزارش", value: formatMoney(finance.summary.liquidity) }] : []),
    ],
  };
}
