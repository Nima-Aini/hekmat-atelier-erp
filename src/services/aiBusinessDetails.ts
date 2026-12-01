import type { BusinessResult } from "@/lib/aiBusinessContract";
import type { CustomerProfileData } from "@/lib/customerProfile";
import { customerProfileStatus } from "@/lib/customerProfile";
import { formatMoney } from "@/lib/dateUtils";

type DetailTable = NonNullable<BusinessResult["table"]>;
const maxRows = 25;
const status = (value: string) => customerProfileStatus[value] ?? "ثبت‌شده";
const time = (value: unknown) => {
  const date = typeof value === "string" ? new Date(value) : null;
  return date && !Number.isNaN(date.valueOf())
    ? new Intl.DateTimeFormat("fa-IR", { dateStyle: "medium", timeZone: "Asia/Tehran" }).format(date)
    : "—";
};
const dataObject = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const display = (value: unknown) => typeof value === "string" && value.trim() ? value : "—";
const detailTable = (columns: string[], rows: string[][]): DetailTable => ({ columns, total: rows.length, rows: rows.slice(0, maxRows) });

export function presentBusinessDetail(operation: string, value: unknown, question: string): BusinessResult | undefined {
  const data = dataObject(value);
  if (!data) return;
  const asOf = new Date().toISOString();
  if (operation === "customer_read") {
    const profile = data.profile as CustomerProfileData | undefined;
    if (!profile?.customer) return;
    const c = profile.customer;
    let table;
    if (/پرداخت|دریافت|تراکنش/.test(question) && profile.financial) {
      table = detailTable(["شماره سند", "تاریخ", "مبلغ", "وضعیت"], profile.financial.receipts.map(row => [row.number, time(row.date), formatMoney(row.amount), status(row.status)]));
    } else if (/خدمت|کار|پیگیری/.test(question)) {
      table = detailTable(["عنوان", "سررسید", "وضعیت"], profile.schedule.map(row => [row.title, time(row.date), status(row.status)]));
    } else if (/قرارداد/.test(question)) {
      table = detailTable(["شماره قرارداد", "تاریخ برنامه", "وضعیت"], profile.projects.flatMap(project => project.contracts.map(row => [row.number, time(row.programDate), status(row.status)])));
    }
    const balance = profile.financial?.summary;
    const measurements = balance ? [
      { label: "ماندهٔ فاکتورهای فعال", value: formatMoney(balance.remaining) },
      { label: "ماندهٔ سررسیدگذشته", value: formatMoney(balance.overdue) },
    ] : [];
    return {
      reply: table ? `پروندهٔ ${c.name} · ${table.total.toLocaleString("fa-IR")} رکورد مرتبط.` : `پروندهٔ ${c.name} پیدا شد.`,
      source: "پرونده مشتری", asOf: profile.generatedAt || asOf, table,
      metrics: table ? measurements : [{ label: "شماره همراه", value: display(c.mobile) }, { label: "ایمیل", value: display(c.email) }, ...measurements],
    };
  }
  if (operation === "contract_read") {
    const c = dataObject(data.contract);
    if (!c) return;
    const total = typeof c.totalAmount === "string" || typeof c.totalAmount === "number" ? formatMoney(c.totalAmount) : undefined;
    return {
      reply: `قرارداد ${display(c.contractNumber)}.`, source: "قراردادها", asOf,
      metrics: [{ label: "وضعیت", value: status(String(c.status)) }, { label: "تاریخ برنامه", value: time(c.programDate) },
        { label: "محل اجرا", value: display(c.executionLocation) }, ...(total ? [{ label: "مبلغ قرارداد", value: total }] : [])],
      table: Array.isArray(c.items) ? detailTable(["آیتم قرارداد"], c.items.flatMap(row => {
        const item = dataObject(row);
        return item ? [[display(item.title)]] : [];
      })) : undefined,
    };
  }
  if (operation === "reservation_read") {
    const r = dataObject(data.reservation);
    if (!r) return;
    return { reply: `رزرو ${display(r.title)}.`, source: "رزروها", asOf,
      metrics: [{ label: "مشتری", value: display(r.customerName) }, { label: "تاریخ رزرو", value: time(r.reservedAt) }, { label: "وضعیت", value: status(String(r.status)) }] };
  }
}
