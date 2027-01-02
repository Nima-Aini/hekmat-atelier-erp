import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { ApiError, assertUuid } from "@/lib/apiError";
import { gregorianToJalali, jalaliToGregorian, parseJalaliString, getBusinessDateTimeParts, tehranDateTimeToUtc } from "@/lib/dateUtils";
import { compactPhone, PhoneExport } from "@/lib/customerPhones";

function invalid(): never { throw new ApiError(400, "فیلترهای دریافت شماره را بررسی کنید."); }

export function phoneRange(period: string, from: string, to: string, now = new Date()) {
  if (period === "all") return null;
  if (period === "custom") {
    const start = parseJalaliString(from), last = parseJalaliString(to);
    if (!start || !last || start > last) invalid();
    const { year, month, day } = getBusinessDateTimeParts(last);
    return { start, end: tehranDateTimeToUtc({ year, month, day: day + 1 }) };
  }
  const { year, month } = gregorianToJalali(now);
  const first = (index: number) => jalaliToGregorian({ year: year + Math.floor(index / 12), month: ((index % 12 + 12) % 12) + 1, day: 1 });
  const index = period === "previous" ? month - 2 : month - 1;
  return period === "year" ? { start: first(0), end: first(12) } : { start: first(index), end: first(index + 1) };
}

export function filters(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid();
  const data = input as Record<string, unknown>;
  const allowed = ["period","basis","category","choice","from","to","name","phone","service","pack","event","ids"];
  if (Object.keys(data).some(k => !allowed.includes(k))) invalid();
  function field(key: string) {
    const v = data[key] ?? "";
    if (typeof v !== "string" || v.length > 160 || v.includes("\0")) invalid();
    return v.trim();
  }
  function pick<T extends string>(key: string, ...options: T[]): T {
    const v = field(key) || options[0];
    return options.find(x => x === v) ?? invalid();
  }
  const ids = data.ids ?? [];
  if (!Array.isArray(ids)) invalid();
  const selected = ids.map(id => { assertUuid(id); return id; });
  const period = pick("period", "all","month","previous","year","custom");
  const basis = pick("basis","registration","contract","event","reservation","visit","last");
  const category = pick("category","all","with","without","signed","draft","cancelled","reservation","visit");
  const choice = pick("choice","primary","secondary","both");
  const range = phoneRange(period, field("from"), field("to"));
  const phone = compactPhone(field("phone"));
  if (field("phone") && !/^\d{1,11}$/.test(phone)) invalid();
  const service = field("service"), pack = field("pack"), event = field("event");
  if (category === "without" && (service || pack || event || (range && ["contract","event"].includes(basis)))) invalid();
  return { category, period, range, basis, choice, phone, name: field("name"), service, pack, event, selected };
}

type Filters = ReturnType<typeof filters>;
const digits = (column: SQL) => sql`regexp_replace(regexp_replace(translate(coalesce(${column},''),'۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩','01234567890123456789'),'[^0-9]','','g'),'^(0098|98)0?9','09')`;
export function customerWhere(f: Filters) {
  const conditions: SQL[] = [sql`true`];
  const contract: SQL[] = [];
  const { range, basis, category } = f;
  function during(column: SQL) {
    if (!range) return sql`true`;
    return sql`${column} >= ${range.start.toISOString()}::timestamp AND ${column} < ${range.end.toISOString()}::timestamp`;
  }
  if (f.selected.length) conditions.push(sql`c.id in (select jsonb_array_elements_text(${JSON.stringify(f.selected)}::jsonb)::uuid)`);
  if (f.name) conditions.push(sql`strpos(lower(c.name),lower(${f.name})) > 0`);
  if (f.phone) conditions.push(sql`(strpos(${digits(sql`c.mobile`)},${f.phone})>0 OR strpos(${digits(sql`c.phone`)},${f.phone})>0)`);
  if (range && basis === "registration") conditions.push(during(sql`c.created_at`));
  if (range && basis === "contract") contract.push(during(sql`k.contract_date`));
  if (range && basis === "event") contract.push(during(sql`coalesce(k.program_date,p.event_date)`));
  if (category === "signed") contract.push(sql`k.status in ('signed','in_progress','completed')`);
  else if (["draft","cancelled"].includes(category)) contract.push(sql`k.status = ${category}`);
  if (f.event) contract.push(sql`(strpos(t.title,${f.event})>0 OR p.event_type=${f.event})`);
  if (f.service) contract.push(sql`exists (select 1 from studio_contract_items i where i.contract_id=k.id and strpos(i.title,${f.service})>0)`);
  if (f.pack) contract.push(sql`(strpos(k.package_snapshot->>'name',${f.pack})>0 OR strpos(p.package_type,${f.pack})>0
    OR exists (select 1 from studio_contract_items i where i.contract_id=k.id and (
      (starts_with(i.notes,'افزوده‌شده از ') and strpos(substr(i.notes,length('افزوده‌شده از ')+1),${f.pack})>0)
      OR (strpos(i.title,${f.pack})>0 and exists (select 1 from studio_catalog cat where cat.kind='package' and cat.name=i.title)))))`);
  if (contract.length || category === "with" || category === "without") {
    conditions.push(sql`${category === "without" ? sql`not` : sql``} exists (
      select 1 from studio_customers s join studio_projects p on p.studio_customer_id=s.id
      join studio_contracts k on k.studio_project_id=p.id left join studio_project_types t on t.id=k.project_type_id
      where s.customer_id=c.id ${contract.length ? sql`and ${sql.join(contract, sql` and `)}` : sql``})`);
  }
  if (category === "reservation" || (range && basis === "reservation")) {
    const normalized = digits(sql`c.mobile`);
    conditions.push(sql`exists (select 1 from studio_reservations r where r.status <> 'converted' and
      (r.customer_id=c.id or (r.customer_id is null and ${normalized} ~ '^09[0-9]{9}$' and ${digits(sql`r.mobile`)}=${normalized}))
      and ${basis === "reservation" ? during(sql`r.reserved_at`) : sql`true`})`);
  }
  if (range && basis === "last") {
    conditions.push(sql`c.id in (select v.customer_id from studio_daily_visits v where v.status='active'
      group by v.customer_id having ${during(sql`max(v.visit_date)`)})`);
  } else if (category === "visit" || (range && basis === "visit")) {
    conditions.push(sql`exists (select 1 from studio_daily_visits v where v.customer_id=c.id and v.status='active'
      and ${basis === "visit" ? during(sql`v.visit_date`) : sql`true`})`);
  }
  return sql.join(conditions, sql` and `);
}

export async function collectPhones(f: Filters, signal: AbortSignal) {
  const result = new PhoneExport(f.choice);
  await db.transaction(async tx => {
    await tx.execute(sql`declare phone_rows no scroll cursor for select c.mobile,c.phone from customers c where ${customerWhere(f)}`);
    for (;;) {
      signal.throwIfAborted();
      const batch = await tx.execute<{ mobile: string; phone: string | null }>(sql`fetch forward 512 from phone_rows`);
      for (const row of batch.rows) result.add(row.mobile, row.phone);
      if (batch.rows.length < 512) break;
    }
    await tx.execute(sql`close phone_rows`);
  });
  return result;
}
