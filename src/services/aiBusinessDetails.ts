import type { BusinessRead, BusinessResult } from "@/lib/aiBusinessContract";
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


export function presentBusinessDetail(operation: string, value: unknown, question: string, pageNumber = 1, read?: BusinessRead): BusinessResult | undefined {
  const data = dataObject(value);
  if (!data) return;
  const asOf = new Date().toISOString();
  const pagination = dataObject(data.pagination);
  const remotePage = typeof pagination?.total === "number" && typeof pagination.pageSize === "number";
  const detailTable = (columns: string[], rows: string[][]): DetailTable => {
    const total = remotePage ? Number(pagination!.total) : rows.length;
    const size = remotePage ? Number(pagination!.pageSize) : maxRows;
    return { columns, total, rows: remotePage ? rows : rows.slice((pageNumber - 1) * size, pageNumber * size),
      ...(read && pageNumber * size < total ? { nextPage: pageNumber + 1, read } : {}) };
  };
  if (operation === "customer_read") {
    const profile = data.profile as CustomerProfileData | undefined;
    if (!profile?.customer) return;
    const c = profile.customer;
    let table;
    if (/پرداخت|دریافت|تراکنش/.test(question) && profile.financial) {
      table = detailTable(["شماره سند", "تاریخ", "مبلغ", "وضعیت"], profile.financial.receipts.map(row => [row.number, time(row.date), formatMoney(row.amount), status(row.status)]));
    } else if (/خدمت|کار|پیگیری/.test(question)) {
      table = detailTable(["عنوان", "سررسید", "وضعیت"], profile.schedule.map(row => [row.title, time(row.date), status(row.status)]));
    } else if (/تاریخچه/.test(question)) {
      table = detailTable(["عنوان", "شرح", "زمان"], profile.history.map(row => [row.title, display(row.description), time(row.date)]));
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
      source: "پرونده مشتری", link: {href: "/customers", label:"باز کردن مشتریان"}, asOf: profile.generatedAt || asOf, table,
      metrics: table ? measurements : [{ label: "شماره همراه", value: display(c.mobile) }, { label: "ایمیل", value: display(c.email) }, ...measurements],
    };
  }
  if (operation === "contract_read") {
    const c = dataObject(data.contract);
    if (!c) return;
    const total = typeof c.totalAmount === "string" || typeof c.totalAmount === "number" ? formatMoney(c.totalAmount) : undefined;
    return {
      reply: `قرارداد ${display(c.contractNumber)}.`, source: "قراردادها", link: { href: "/contracts", label: "باز کردن قراردادها" }, asOf,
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
    return { reply: `رزرو ${display(r.title)}.`, source: "رزروها", link: {href: "/reservations", label:"باز کردن رزروها"}, asOf,
      metrics: [{ label: "مشتری", value: display(r.customerName) }, { label: "تاریخ رزرو", value: time(r.reservedAt) }, { label: "وضعیت", value: status(String(r.status)) }] };
  }
  const objects = (value: unknown) => Array.isArray(value) ? value.flatMap(row => {
    const item = dataObject(row);
    return item ? [item] : [];
  }) : [];
  const number = (value: unknown) => typeof value === "number" || (typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value)) ? formatMoney(value) : "—";
  const list = (source: string, columns: string[], rows: string[][], exactTotal?: number): BusinessResult => {
    const table = detailTable(columns, rows);
    if (exactTotal !== undefined && exactTotal >= rows.length) table.total = exactTotal;
    return { reply: rows.length ? `${rows.length.toLocaleString("fa-IR")} رکورد از ${source} دریافت شد.` : "در این محدوده رکوردی پیدا نشد.", source, asOf, table };
  };
  const page = dataObject(data.pagination);
  const total = typeof page?.total === "number" ? page.total : undefined;
  if (operation === "personnel_read") {
    const person = dataObject(data.personnel);
    if (!person) return;
    if (/دستمزد|حقوق|پرداخت/.test(question)) return list("دستمزد پرسنل", ["نوع", "مبلغ", "وضعیت"],
      objects(person.salaryRecords).map(r => [display(r.salaryType), number(r.totalCalculated), status(String(r.paymentStatus))]));
    return { source: "پرسنل", asOf, reply: display(person.fullName), metrics: [{ label: "نقش", value: display(person.primaryRole) }, { label: "شماره همراه", value: display(person.mobile) }] };
  }
  if (operation === "equipment_read") {
    const equipment = dataObject(data.equipment);
    if (!equipment) return;
    return { ...list("آفیش تجهیز", ["پروژه", "شروع", "پایان", "وضعیت"], objects(equipment.reservations).map(r =>
      [display(r.projectTitle), time(r.reservedFrom), time(r.reservedTo), status(String(r.status))])),
      metrics: [{ label: "تجهیز", value: display(equipment.title) }, { label: "وضعیت", value: status(String(equipment.status)) }] };
  }
  if (operation === "projects_list") return list("پروژه‌ها", ["شماره", "عنوان", "تاریخ", "وضعیت"], objects(data.projects).map(r =>
    [display(r.projectNumber), display(r.title), time(r.eventDate), status(String(r.status))]), total);
  if (operation === "contracts_list") return list("قراردادها", ["شماره", "اجرای برنامه", "وضعیت"], objects(data.contracts).map(r =>
    [display(r.contractNumber), time(r.programDate), status(String(r.status))]), total);
  if (operation === "reservations_list") return list("رزروها", ["عنوان", "زمان", "وضعیت"], objects(data.reservations).map(r =>
    [display(r.title), time(r.reservedAt), status(String(r.status))]));
  if (operation === "personnel_list") return list("پرسنل", ["نام", "نقش", "وضعیت"], objects(data.personnel).map(r =>
    [display(r.fullName), display(r.primaryRole), status(String(r.status))]), total);
  if (operation === "equipment_list") return list("تجهیزات", ["نام", "دسته", "وضعیت"], objects(data.equipment).map(r =>
    [display(r.title), display(r.category), status(String(r.status))]), total);
  if (operation === "daily_visits_list") return list("مراجعات روزانه", ["عنوان", "تاریخ", "وضعیت"], objects(data.visits).map(r =>
    [display(r.title), time(r.visitDate), status(String(r.status))]));
  if (operation === "calendar_events_list") return list("رویدادهای تقویم", ["عنوان", "شروع", "پایان", "وضعیت"],
    objects(data.events).map(r => [display(r.title), time(r.startTime), time(r.endTime), status(String(r.status))]));
  if (operation === "calendar_read") return list("تقویم", ["روز", "شماره قرارداد", "عنوان"], objects(dataObject(data.calendar)?.days).flatMap(day =>
    objects(day.contracts).map(r => [time(day.date), display(r.contractNumber), display(dataObject(r.project)?.title)])));
  if (operation === "planning_list") return list("برنامه‌ریزی", ["قرارداد", "آیتم", "پرسنل", "تعداد تجهیز", "تعداد اجاره"],
    objects(dataObject(data.planning)?.contracts).flatMap(c => objects(c.items).map(r =>
      [display(c.contractNumber), display(r.title), objects(r.personnelAssignments).map(p => display(p.personnelName)).join("، ") || "—",
        String(objects(r.equipmentAssignments).length), String(objects(r.rentalRequirements).length)])));
  if (operation === "settings_read") {
    const identity = dataObject(dataObject(data.config)?.identity);
    return { ...list("تنظیمات کسب‌وکار", ["نوع پروژه", "وضعیت"], objects(data.projectTypes).map(r => [display(r.title), r.active ? "فعال" : "غیرفعال"])),
      ...(identity ? { metrics: [{ label: "نام آتلیه", value: display(identity.name) }, { label: "شماره تماس", value: display(identity.phone) }] } : {}) };
  }
  if (operation === "reports_read") {
    const reports = dataObject(data.reports);
    const projects = dataObject(reports?.projects);
    return { reply: "خلاصهٔ آمار ثبت‌شده در سامانه.", source: "گزارش‌ها", asOf,
      metrics: Object.entries({ total: "تعداد کل پروژه", active: "پروژهٔ فعال", completed: "پروژهٔ تکمیل‌شده" }).flatMap(([key, label]) =>
        typeof projects?.[key] === "number" ? [{ label, value: projects[key].toLocaleString("fa-IR") }] : []) };
  }

}
