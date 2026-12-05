import { and, eq, exists, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, studioCustomers, studioProjects } from "@/db/schema";
import { ApiError } from "@/lib/apiError";
import type { BusinessCollection, BusinessRead, BusinessResult } from "@/lib/aiBusinessContract";
import { formatDateRangeJalali, nextTehranBusinessWeek, formatMoney, formatNumber, getBusinessDateTimeParts, getBusinessWeekday, getEndOfDayJalali, getJalaliMonthLength, getJalaliPresetRange, getStartOfDayJalali, gregorianToJalali, jalaliToGregorian, parseReportDateParam, tehranDateTimeToUtc, toLatinDigits } from "@/lib/dateUtils";
import { assertAIAdministrator, canAccessPermission, getScopedProjectIds, type EmployeeContext } from "./access";
import { getAtelierFinanceCenter } from "./studio/financeCenter";
import { readManagementReport } from "./aiManagementReads";
import { readAICollection } from "./aiBusinessCollections";
import { listStudioCustomers } from "./studio/customerService";

export const normalizeBusinessText = (text: string) => toLatinDigits(text)
  .replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/[\u200c\u200d]/g, " ").replace(/\s+/g, " ").trim();

const customerWord = /مشتری/;
export function recognizeBusinessRead(message: string): BusinessRead | undefined {
  const text = normalizeBusinessText(message);
  if (!text || /ثبت کن|ایجاد کن|ویرایش کن|تغییر بده|اضافه کن|حذف کن|اصلاح کن|پرداخت کن/.test(text)) return;
  if (/سود|سودآوری/u.test(text) && /پیشنهاد|چطور|چگونه|راهکار/u.test(text)) return {kind:"finance",period:text};
  if (/قیمت گذاری|فرصت افزایش درآمد|برای افزایش درآمد/.test(text)) return { kind: "management", report: "pricing", period: text };
  if (/مشتری/.test(text) && /تکراری|بازگشتی|وفادار|رتبه.*ارزش/.test(text)) return { kind: "management", report: "retention", period: text };
  if (/تجهیز/.test(text) && /بهره.برداری|استفاده|نیاز.*سرویس|نگهداری|پرتقاضا/.test(text)) return { kind: "management", report: "equipment", period: text };
  if (/پرسنل|کارکنان/.test(text) && /هزینه|بهره.وری|بار کاری|تخصیص ها/.test(text)) return { kind: "management", report: "staffing", period: text };
  if (/رزرو|تقویم|برنامه کاری/.test(text) && /ظرفیت|بار کاری|شلوغ|تراکم/.test(text)) return { kind: "management", report: "calendar", period: text };
  if (/مشتری|بدهکاران/.test(text) && /بدهکار|بدهی|مانده بده|مانده حساب/.test(text)) return /سررسید|بیشترین|رتبه/.test(text) ? { kind: "finance", period: text } : { kind: "debtors" };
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
      : found === "reservations" ? /هفته آینده/.test(text) ? "next_week" : /امروز/.test(text) ? "today" : /فردا/.test(text) ? "tomorrow" : /آینده|نزدیک/.test(text) ? "upcoming" : undefined
      : found === "personnel" && /فعال/.test(text) ? "active" : found === "equipment" && /سرویس|تعمیر/.test(text) ? "maintenance" : undefined;
    return { kind: found, count: /چند|تعداد|شمار/.test(text), filter };
  }
  if (/وضعیت مالی|عملکرد مالی|گزارش مالی|مشکلات مالی|جریان نقد|دریافتی|پرداختی|سود|زیان|درآمد|هزینه ها|حساب مالی|حساب بانکی|تراکنش|مطالبات|دریافتنی|پرداختنی|تعهد|پیش بینی|ماه قبل|ماه گذشته/.test(text)) return { kind: "finance", period: text };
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
  if (/هفته آینده/.test(text)) return nextTehranBusinessWeek(now);
  for (const [phrase, preset] of presets) if (text.includes(phrase)) return getJalaliPresetRange(preset)!;
  const relativeDay = /دیروز/.test(text) ? -1 : /پس\s*فردا/.test(text) ? 2 : /فردا/.test(text) ? 1 : /امروز/.test(text) ? 0 : null;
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
  if (read.kind === "management") return readManagementReport(actor, read, projectIds, resolveBusinessPeriod(read.period), page);
  if (read.kind === "view") throw new ApiError(400, "مسیر خواندن معتبر نیست.");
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
  const query = normalizeBusinessText(read.period);
  const scope = (range: { start: Date; end: Date }) => getAtelierFinanceCenter(projectIds, !projectIds, range);
  const buildTable = (source: string, period: string, columns: string[], rows: string[][], metrics?: BusinessResult["metrics"], note?: string): BusinessResult => ({
    source, period, asOf, reply: note ?? (rows.length ? "نتیجه بر اساس داده‌های مالی ثبت‌شده است." : "در این محدوده داده‌ای پیدا نشد."),
    metrics, table: { columns, total: rows.length, rows: rows.slice((page - 1) * pageSize, page * pageSize), read, nextPage: rows.length > page * pageSize ? page + 1 : undefined },
  });
  if (/سود|سودآوری/u.test(query) && /پیشنهاد|چطور|چگونه|راهکار/u.test(query)) {
    const history= /از .*تا|این ماه|امسال|ماه قبل|ماه گذشته/.test(query) ? resolveBusinessPeriod(query) : getJalaliPresetRange("last_6_months")!;
    const finance=await scope(history);
    const today=getStartOfDayJalali();
    const overdue=finance.receivables.filter(row=>row.dueDate && row.dueDate<today).sort((a,b)=>b.amount-a.amount);
    const historicalProfit=canProfit ? finance.profitability.filter(row=>row.createdAt>=history.start && row.createdAt<=history.end) : [];
    const losses=historicalProfit.filter(row=>row.profit<0).sort((a,b)=>a.profit-b.profit);
    const costs=finance.reports.expensesByCategory.slice().sort((a,b)=>b.amount-a.amount);
    const recommendations: string[]=[];
    if (overdue[0]) recommendations.push(`پیگیری وصول را از قرارداد ${overdue[0].contractNumber} با ماندهٔ ${formatMoney(overdue[0].amount)} شروع کنید. وصول بدهی نقدینگی را بهبود می‌دهد.`);
    if (losses[0]) recommendations.push(`ریز هزینه‌های پروژهٔ «${losses[0].projectTitle}» را قبل از قیمت‌گذاری پروژهٔ مشابه بررسی کنید. زیان برآوردی این مورد ${formatMoney(-losses[0].profit)} است.`);
    if (costs[0]?.amount>0) recommendations.push(`برای دستهٔ «${costs[0].label}» که در این دوره ${formatMoney(costs[0].amount)} هزینه ثبت کرده، نرخ و میزان مصرف را جداگانه بررسی کنید.`);
    return { ...buildTable("مرکز مالی · بررسی مدیریتی",formatDateRangeJalali(history.start,history.end),["قرارداد سررسیدگذشته","مشتری","مانده"],
      overdue.map(row=>[row.contractNumber,row.customerName??"—",formatMoney(row.amount)]),
      [{label:"وصول ثبت‌شده در دوره",value:formatMoney(finance.reports.totals.collected)},
        {label:"هزینهٔ ثبت‌شده در دوره",value:formatMoney(finance.reports.totals.postedExpenses)},
        {label:"ماندهٔ سررسیدگذشته در زمان گزارش",value:formatMoney(overdue.reduce((sum,row)=>sum+row.amount,0))}],
      recommendations.length ? "ارقام ثبت‌شده و پیشنهادهای مدیریتی در زیر آمده‌اند." : "در این بازه دادهٔ کافی برای اولویت‌بندی پیشنهادها وجود ندارد."),
      recommendations };
  }
  if (/روند.*(?:درآمد|دریافت)|تاریخچه.*(?:درآمد|دریافت)/.test(query)) {
    const range = /از .*تا|سه ماه|امسال/.test(query) ? resolveBusinessPeriod(read.period) : getJalaliPresetRange("last_3_months")!;
    const finance = await scope(range);
    const totals = new Map<string, {received: number; paid: number}>();
    const add = (rows: typeof finance.receipts | typeof finance.payments, column: "received" | "paid") => {
      for (const row of rows) {
        if (row.paymentDate < range.start || row.paymentDate > range.end) continue;
        const { year, month } = gregorianToJalali(row.paymentDate);
        const key = `${year}/${String(month).padStart(2, "0")}`;
        const entry = totals.get(key) ?? {received: 0, paid: 0};
        entry[column] += row.amount;
        totals.set(key, entry);
      }
    };
    add(finance.receipts, "received");
    add(finance.payments, "paid");
    return buildTable("روند ماهانهٔ تراکنش‌های مالی", formatDateRangeJalali(range.start, range.end),
      ["ماه شمسی", "دریافت", "پرداخت", "خالص نقدینگی"],
      [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([date, row]) =>
        [date, formatMoney(row.received), formatMoney(row.paid), formatMoney(row.received - row.paid)]), undefined,
      "ارقام از تراکنش‌های ثبت‌شده در بازه هستند. ماه‌هایی که تراکنش ندارند در جدول نمی‌آیند.");
  }
  if (/این ماه/.test(query) && /ماه (قبل|گذشته)/.test(query)) {
    const current = getJalaliPresetRange("this_month")!;
    const previous = getJalaliPresetRange("last_month")!;
    const [a, b] = await Promise.all([scope(current), scope(previous)]);
    const x = a.reports.totals, y = b.reports.totals;
    const metric = (label: string, current: number, previous: number) => [label, formatMoney(current), formatMoney(previous), formatMoney(current - previous)];
    return buildTable("مقایسهٔ مالی", `این ماه: ${formatDateRangeJalali(current.start, current.end)} · ماه قبل: ${formatDateRangeJalali(previous.start, previous.end)}`,
      ["شاخص", "این ماه تا امروز", "کل ماه قبل", "اختلاف"], [metric("وجه دریافت‌شده", x.collected, y.collected),
        metric("وجه پرداخت‌شده", x.paid, y.paid), metric("خالص نقدینگی", x.collected - x.paid, y.collected - y.paid),
        ...(canProfit ? [metric("سود برآوردی قراردادها", x.estimatedContractProfit ?? 0, y.estimatedContractProfit ?? 0)] : [])],
      undefined, "ماه جاری تا امروز با تمام ماه قبل مقایسه شده است.");
  }
  if (/هفته آینده/.test(query) && /مالی|پیش بینی|جریان نقد/.test(query)) {
    const range = resolveBusinessPeriod(query);
    const finance = await scope(range);
    const within = (date: Date | null | undefined) => date && date >= range.start && date <= range.end;
    const incoming = finance.receivableSources.filter(row => within(row.dueDate));
    const outgoing = finance.expenses.filter(row => row.remainingAmount > 0 && within(row.dueDate));
    const expectedIn = incoming.reduce((sum, row) => sum + row.remainingAmount, 0);
    const expectedOut = outgoing.reduce((sum, row) => sum + row.remainingAmount, 0);
    const scheduling = !projectIds && /کاری|تقویم|رزرو/.test(query) && await canAccessPermission(actor, "studio.calendar.view")
      ? await readManagementReport(actor, {kind: "management", report: "calendar", period: query}, null, range, 1) : null;
    return buildTable("سررسیدهای مالی هفتهٔ آینده", formatDateRangeJalali(range.start, range.end), ["نوع", "عنوان", "مانده", "سررسید"],
      [...incoming.map(row => ["وصول", row.title, formatMoney(row.remainingAmount), formatDateRangeJalali(row.dueDate!, row.dueDate!)]),
        ...outgoing.map(row => ["پرداخت", row.title, formatMoney(row.remainingAmount), formatDateRangeJalali(row.dueDate!, row.dueDate!)])],
      [{label:"وصول موردانتظار",value:formatMoney(expectedIn)}, {label:"پرداخت موردانتظار",value:formatMoney(expectedOut)},
        {label:"خالص برآورد",value:formatMoney(expectedIn-expectedOut)},
        ...(scheduling ? [{label:"روزهای دارای بار سنگین قرارداد",value:formatNumber(scheduling.table?.rows.filter(row => row[3] === "سنگین").length ?? 0)}] : [])],
      "برآورد از مانده و سررسید فاکتورها و تعهدات ثبت‌شده است. ارقام به معنای دریافت و پرداخت قطعی نیستند.");
  }
  if (/آینده|پیش بینی|تعهد|پرداختنی/.test(query) && !/از .*تا/.test(query)) {
    const finance = await getAtelierFinanceCenter(projectIds, !projectIds);
    const obligation = /تعهد|پرداختنی/.test(query) && !/هفته|آینده|پیش بینی/.test(query);
    if (obligation) {
      return buildTable("تعهدات مالی", "مانده در زمان گزارش", ["عنوان", "سررسید", "مانده"],
        finance.expenses.filter(row => row.remainingAmount > 0).sort((a,b) => +(a.dueDate ?? new Date(8640000000000000)) - +(b.dueDate ?? new Date(8640000000000000)))
          .map(row => [row.title, row.dueDate ? formatDateRangeJalali(row.dueDate, row.dueDate) : "بدون سررسید", formatMoney(row.remainingAmount)]));
    }
    const forecast = finance.forecast.filter(row => !/هفته/.test(query) || row.days === 7);
    return buildTable("برآورد جریان نقد", "از امروز به بعد", ["روز آینده", "وصول موردانتظار", "پرداخت موردانتظار", "خالص برآورد"],
      forecast.map(row => [formatNumber(row.days), formatMoney(row.incoming), formatMoney(row.outgoing), formatMoney(row.net)]), undefined,
      "برآورد براساس سررسید و ماندهٔ ثبت‌شده است. وصول یا پرداخت آینده قطعی نیست.");
  }
  if (/مطالبات|دریافتنی|بدهی|بدهکار|سررسید/.test(query)) {
    const finance = await getAtelierFinanceCenter(projectIds, !projectIds);
    const today = getStartOfDayJalali();
    const rows = finance.receivables.map(row => ({ ...row, age: row.dueDate ? Math.max(0, Math.floor((+today - +getStartOfDayJalali(row.dueDate))/86400000)) : null }));
    const overdue = rows.filter(row => (row.age ?? 0) > 0);
    const selected = /سررسید گذشته|سررسیدگذشته|معوق/.test(query) ? overdue : rows;
    const groups = [
      { label: "۱ تا ۳۰ روز", from: 1, to: 30 }, { label: "۳۱ تا ۶۰ روز", from: 31, to: 60 },
      { label: "۶۱ تا ۹۰ روز", from: 61, to: 90 }, { label: "بیش از ۹۰ روز", from: 91, to: Infinity },
    ];
    return buildTable("مانده فاکتور قرارداد", "در زمان گزارش", ["قرارداد", "مشتری", "روز گذشته از سررسید", "مانده"],
      selected.sort((a,b) => b.amount - a.amount).map(row => [row.contractNumber, row.customerName ?? "—", row.age === null ? "بدون سررسید" : formatNumber(row.age), formatMoney(row.amount)]),
      [{ label: "کل مانده سررسیدگذشته", value: formatMoney(overdue.reduce((sum,row) => sum + row.amount,0)) }, ...groups.map(group =>
        ({label: group.label, value: formatMoney(overdue.filter(row => row.age! >= group.from && row.age! <= group.to).reduce((sum,row) => sum + row.amount, 0)) }))],
      "سررسید فاکتور مبنای سن مطالبات است. ماندهٔ اقساط جداگانه به این ارقام اضافه نشده است.");
  }
  const profitRanking = /سود|زیان/.test(query) && /قرارداد|پروژه|خدمت/.test(query);
  const allHistory = profitRanking && !/از .*تا|ماه|امسال|امروز|دیروز|هفته|فردا|فروردین|اردیبهشت|خرداد|تیر|مرداد|شهریور|مهر|آبان|آذر|دی ماه|بهمن|اسفند/u.test(query);
  const range = allHistory ? {start:new Date("1900-01-01T00:00:00Z"),end:new Date()} : resolveBusinessPeriod(read.period);
  if (/سود|زیان/.test(query) && /قرارداد|پروژه|خدمت/.test(query)) {
    if (!canProfit) throw new ApiError(403, "دسترسی مشاهدهٔ سود وجود ندارد.");
    const finance = await scope(range);
    const both = /سود/.test(query) && /زیان/.test(query);
    const onlyLoss = !both && /زیان/.test(query);
    const eligible = finance.profitability.filter(row => +row.createdAt >= +range.start && +row.createdAt <= +range.end);
    const ranked = both ? [...eligible.filter(row=>row.profit>0).sort((a,b)=>b.profit-a.profit).slice(0,10),
      ...eligible.filter(row=>row.profit<0).sort((a,b)=>a.profit-b.profit).slice(0,10)]
      : eligible.filter(row=>!onlyLoss || row.profit<0).sort((a,b)=>onlyLoss ? a.profit-b.profit : b.profit-a.profit);
    const period = allHistory ? "همهٔ سوابق واجد شرایط تا امروز" : formatDateRangeJalali(range.start,range.end);
    if (/خدمت/.test(query)) return buildTable("سود برآوردی بر اساس نوع پروژه", period,
      ["نوع پروژه", "سود برآوردی"], finance.reports.profitByProjectType.sort((a,b) => b.amount - a.amount).map(row => [row.label, formatMoney(row.amount)]),
      undefined, "هزینه‌ها در سطح پروژه ثبت می‌شوند. سود جداگانهٔ هر خدمت از این داده‌ها قابل محاسبه نیست.");
    return buildTable("سود برآوردی قرارداد", period, ["قرارداد", "پروژه", "درآمد قراردادی", "هزینه منتسب", "سود برآوردی"],
      ranked.map(row => [row.contractNumber, row.projectTitle, formatMoney(row.revenue), formatMoney(row.costs), formatMoney(row.profit)]));
  }
  if (/تراکنش|حساب بانکی|حساب مالی/.test(query)) {
    const finance = await scope(range);
    if (/تراکنش/.test(query)) return buildTable("تراکنش مالی", formatDateRangeJalali(range.start, range.end), ["سند", "نوع", "حساب", "تاریخ", "مبلغ"],
      [...finance.receipts.map(row => ({ ...row, direction: "دریافت" })), ...finance.payments.map(row => ({ ...row, direction: "پرداخت" }))]
        .filter(row => +row.paymentDate >= +range.start && +row.paymentDate <= +range.end).sort((a,b) => +b.paymentDate - +a.paymentDate)
        .map(row => [row.paymentNumber, row.direction, row.accountName, formatDateRangeJalali(row.paymentDate,row.paymentDate), formatMoney(row.amount)]));
    if (projectIds || !await canAccessPermission(actor, "studio.finance.accounts")) throw new ApiError(403, "ماندهٔ حساب‌ها نیاز به دسترسی مالی سراسری دارد.");
    return buildTable("حساب‌های مالی", "مانده در زمان گزارش", ["حساب", "مانده"], finance.accounts.map(row => [row.name, formatMoney(row.balance)]));
  }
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
