import { assistantCustomerContact } from "./studio/customerService";
import { expandPackageToContractItems, packageComponentIds } from "@/lib/atelierCatalog";
import { listAtelierCatalog } from "./studio/catalog";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, studioCustomers, studioDailyVisitTitles } from "@/db/schema";
import { ApiError, assertUuidWithMessage } from "@/lib/apiError";
import type { AIFieldChange } from "@/lib/aiActionContract";
import { formatMoney, getBusinessDateTimeParts, parseReportDateParam, tehranDateTimeToUtc } from "@/lib/dateUtils";
import { fixedMoney, moneyUnits, parseContractPlan, parseInstallmentDates, splitInstallments } from "@/lib/contractPaymentPlan";
import { resolveDailyVisitItem } from "@/lib/dailyVisitItems";
import { normalizeBusinessText, resolveBusinessPeriod } from "./aiBusinessReads";
import { assertEquipmentScheduleAvailable, assertPersonnelScheduleAvailable, assertReservationResources } from "./studio/scheduling";
import { resolveAIReference } from "./aiReferences";
import { assertReservationTimeSlot, calculateContractPricing, listProjectTypes, normalizeProjectFields, previewContractTypeMetadata } from "./studio/finalWorkflow";

export const creationOperations = ["customer_create", "reservation_create", "contract_create", "personnel_create", "equipment_create", "calendar_event_create", "daily_visit_create", "planning_equipment_assign", "planning_personnel_assign", "planning_rental_create"] as const;
export type CreationOperation = typeof creationOperations[number];
export const isCreation = (operation: string): operation is CreationOperation => creationOperations.some(name => name === operation);

export function normalizeIranianPhone(value: string) {
  return normalizeBusinessText(value).replace(/[\s()-]/g, "").replace(/^(?:\+98|0098|98)(?=9\d{9}$)/, "0");
}

export function readCreationDate(value: string) {
  const date = normalizeBusinessText(value);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(date)) {
    const instant = new Date(date);
    if (!Number.isNaN(instant.getTime()) && parseReportDateParam(date.slice(0, 10))) return instant;
  }
  const clock = date.match(/(?:ساعت\s+)?(\d{1,2}):(\d{2})/) ?? date.match(/ساعت\s+(\d{1,2})(?![\d:])/);
  const day = date.match(/\d{4}[/-]\d{1,2}[/-]\d{1,2}/)?.[0];
  const relative = /امروز|فردا|دیروز/.test(date);
  if (clock && (day || relative)) {
    const localDate = day ? parseReportDateParam(day) : resolveBusinessPeriod(date).start;
    let hour = Number(clock[1]);
    const minute = Number(clock[2] ?? 0);
    if (/عصر|بعدازظهر|بعد از ظهر|شب/.test(date) && hour < 12) hour += 12;
    if (/صبح|بامداد/.test(date) && hour === 12) hour = 0;
    if (localDate && hour < 24 && minute < 60) {
      const { year, month, day } = getBusinessDateTimeParts(localDate);
      return tehranDateTimeToUtc({ year, month, day, hour, minute });
    }
  }
  throw new ApiError(422, "تاریخ و ساعت را مشخص کنید، مثلاً «فردا ساعت ۱۶:۳۰» یا «۱۴۰۵/۰۹/۲۰ ساعت ۱۴».", "AI_CREATION_DATE_REQUIRED");
}

function planAmount(value: string) {
  return new Intl.NumberFormat("fa-IR",{maximumFractionDigits:2}).format(Number(value)) + " تومان";
}

function dateLabel(date: Date) {
  return new Intl.DateTimeFormat("fa-IR", { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Tehran" }).format(date);
}

export async function contractTypeSelection(value: string) {
  const reference = normalizeBusinessText(value);
  const types = (await listProjectTypes()).filter(type => normalizeBusinessText(type.title) === reference || type.code === reference);
  if (types.length !== 1) throw new ApiError(422, "نوع قرارداد را با عنوان دقیق یکی از انواع فعال تنظیمات مشخص کنید.");
  return { type: types[0], fields: normalizeProjectFields(types[0].fieldSchema) };
}
const catalogText = (value: string) => normalizeBusinessText(value).toLowerCase().replace(/^پکیج\s+/u, "").replace(/\s+/g,"");
export async function activeDraftCatalog() {
  const catalog = (await listAtelierCatalog()).filter(row => row.kind === "service" || row.kind === "package");
  return catalog.map(row => {
    const items = row.kind === "package" ? expandPackageToContractItems(row, catalog)
      : [{ title: row.name, description: row.description ?? "", quantity: 1, unitPrice: Number(row.basePrice), notes: "" }];
    return { ...row, items, base_price: items.length ? calculateContractPricing(items).total.toFixed(2) : null };
  });
}

export async function readContractDraftPricing(provided: Record<string, unknown>) {
  const selectedIds = typeof provided.catalogIds === "string" ? provided.catalogIds.split(",") : [];
  selectedIds.forEach(id => assertUuidWithMessage(id));
  const active = await activeDraftCatalog();
  const selected = selectedIds.length
    ? selectedIds.flatMap(id => active.filter(row => row.id === id))
    : await resolveDraftCatalog(typeof provided.itemRef === "string" ? provided.itemRef : "", active);
  if (selected.length > 10 || new Set(selected.map(row => row.id)).size !== selected.length ||
      (selectedIds.length && selected.length !== selectedIds.length))
    throw new ApiError(409, "یکی از اقلام کاتالوگ دیگر فعال نیست. دوباره انتخاب کنید.", "AI_CATALOG_SELECTION");
  const rawItems: Record<string, unknown>[] = selected.flatMap(row => row.items);
  const zero = selected.find(row => row.base_price === null || Number(row.base_price) === 0);
  if (zero) throw new ApiError(422, zero.base_price === null
    ? 'قیمت «' + zero.name + '» در دسترس نیست. یکی از خدمات پکیج غیرفعال است یا پیدا نشد.'
    : 'قیمت «' + zero.name + '» صفر است. قلم دیگری انتخاب کنید یا قلم دستیِ قیمت‌دار وارد کنید.', "AI_CATALOG_SELECTION");
  if (provided.manualTitle && provided.manualAmount) {
    rawItems.push({ title: provided.manualTitle, quantity: 1, unitPrice: fixedMoney(moneyUnits(provided.manualAmount, "قیمت قلم دستی")) });
  }
  if (!rawItems.length) throw new ApiError(422, "برای محاسبهٔ مبلغ، قلم قرارداد را انتخاب کنید.", "AI_CATALOG_SELECTION");
  const references = new Map(selected.map(row => [row.id, row]));
  for (const row of selected) for (const id of packageComponentIds(row)) {
    const component = active.find(item => item.id === id);
    if (component) references.set(id, component);
  }
  return {
    rawItems,
    selected,
    subtotal: moneyUnits(calculateContractPricing(rawItems).total.toFixed(2), "جمع اقلام"),
    expectedCatalog: [...references.values()].map(row => ({
      id: row.id, name: row.name, description: row.description, price: row.basePrice, kind: row.kind,
      itemIds: packageComponentIds(row), revision: row.updatedAt.toISOString(),
    })),
  };
}

export async function resolveDraftCatalog(reference: string, rows?: Awaited<ReturnType<typeof activeDraftCatalog>>) {
  const catalog = rows ?? await activeDraftCatalog();
  const match = (text: string) => {
    const value = catalogText(text);
    const candidates = /^پکیج\s+/u.test(normalizeBusinessText(text)) ? catalog.filter(row=>row.kind==="package") : catalog;
    const exact = candidates.filter(row => catalogText(row.name) === value);
    return exact.length || value.length < 2 ? exact : candidates.filter(row => catalogText(row.name).includes(value));
  };
  const full = reference ? match(reference) : [];
  const selected = full.length ? [full] : reference.split(/[,،]/).map(value => value.trim()).filter(Boolean).map(match);
  if (selected.length > 10 || selected.some(rows => rows.length !== 1)) throw new ApiError(422, "خدمت یا پکیج یکتا پیدا نشد. یکی از گزینه‌های فعال را انتخاب کنید.", "AI_CATALOG_SELECTION");
  const matches = selected.map(rows => rows[0]);
  if (new Set(matches.map(row => row.id)).size !== matches.length) throw new ApiError(422, "خدمت یا پکیج تکراری وارد شده است.", "AI_CATALOG_SELECTION");
  return matches;
}
export function contractDraftDiscount(provided: Record<string, unknown>, subtotal: bigint) {
  if (provided.discount && provided.discountPercent) throw new ApiError(422, "تخفیف را فقط به‌صورت مبلغ ثابت یا درصد مشخص کنید.", "AI_DRAFT_DISCOUNT");
  const percent = provided.discountPercent ? moneyUnits(provided.discountPercent, "درصد") : BigInt(0);
  if (percent > BigInt(10000)) throw new ApiError(422, "درصد تخفیف حداکثر ۱۰۰ است.");
  const discount = provided.discount ? moneyUnits(provided.discount, "تخفیف") : (subtotal * percent + BigInt(5000)) / BigInt(10000);
  if (discount > subtotal) throw new ApiError(422, "تخفیف نباید بیشتر از جمع اقلام باشد.", "AI_DRAFT_DISCOUNT");
  return discount;
}

export async function getCreationPreview(operation: CreationOperation, provided: Record<string, unknown>) {
  let input: Record<string, unknown>;
  let comparison: AIFieldChange[];
  let params: { itemId: string } | undefined;
  const item = (field: string, value: string): AIFieldChange => ({ field, before: null, after: value });
  if (operation === "customer_create") {
    const mobile = normalizeIranianPhone(String(provided.mobile));
    if (!/^09\d{9}$/.test(mobile)) throw new ApiError(422, "شماره همراه مشتری معتبر نیست.");
    const [existing] = await db.select({ id: customers.id }).from(customers).where(eq(customers.mobile, mobile)).limit(1);
    if (existing) throw new ApiError(409, "این شماره همراه قبلاً برای مشتری ثبت شده است.");
    const second = await assistantCustomerContact(provided.phone);
    input = { name: provided.name, mobile, ...(second ? { phone: second.phone } : {}) };
    comparison = [item("نام مشتری", String(provided.name)), item("شماره تماس اول", mobile)];
    if (second) comparison.push(item(second.label, second.phone));
  } else if (operation === "personnel_create") {
    const mobile = normalizeIranianPhone(String(provided.mobile));
    if (!/^09\d{9}$/.test(mobile)) throw new ApiError(422, "شماره همراه پرسنل معتبر نیست.");
    input = { fullName: provided.fullName, mobile, primaryRole: provided.primaryRole };
    comparison = [item("نام پرسنل", String(provided.fullName)), item("شماره همراه", mobile), item("نقش کاری", String(provided.primaryRole)), item("حساب ورود", "ایجاد نمی‌شود")];
  } else if (operation === "equipment_create") {
    input = { title: provided.title, category: provided.category };
    comparison = [item("نام تجهیز", String(provided.title)), item("دسته", String(provided.category)), item("وضعیت اولیه", "سالم و در آتلیه")];
  } else if (operation === "planning_equipment_assign" || operation === "planning_personnel_assign" || operation === "planning_rental_create") {
    const equipment = operation === "planning_equipment_assign";
    const contract = await resolveAIReference("contract", "قرارداد", undefined, provided.contractRef);
    const lineRef = normalizeBusinessText(String(provided.itemRef));
    const { rows } = await db.execute(sql`SELECT i.id, i.title FROM studio_contract_items i JOIN studio_contracts r ON r.id=i.contract_id
      WHERE r.id=${contract.id}::uuid AND r.status='signed' AND lower(trim(i.title))=lower(${lineRef}) LIMIT 2`);
    if (rows.length !== 1) throw new ApiError(422, "یک آیتم فعال و یکتا از قرارداد تأییدشده مشخص کنید.");
    const start = readCreationDate(String(provided.start));
    const end = readCreationDate(String(provided.end));
    if (start >= end) throw new ApiError(422, "زمان پایان باید پس از شروع باشد.");
    params = { itemId: String(rows[0].id) };
    const itemId = params.itemId;
    if (operation === "planning_rental_create") {
      const estimatedCost = fixedMoney(moneyUnits(provided.estimatedCost, "برآورد هزینه اجاره"));
      return { params, input: { itemTitle: provided.itemTitle, supplierName: provided.supplierName,
        neededAt: start.toISOString(), returnAt: end.toISOString(), estimatedCost, notes: provided.notes },
        comparison: [item("قرارداد", contract.label), item("آیتم قرارداد", String(rows[0].title)), item("تجهیز اجاره‌ای", String(provided.itemTitle)),
          item("اجاره‌دهنده", String(provided.supplierName)), item("دریافت تجهیز", dateLabel(start)), item("بازگشت تجهیز", dateLabel(end)),
          item("هزینه برآوردی", formatMoney(estimatedCost)), item("پرداخت", "بدون پرداخت وجه")] };
    }
    const resource = await resolveAIReference(equipment ? "equipment" : "personnel", equipment ? "تجهیز" : "پرسنل", undefined, provided.resourceRef);
    input = { startsAt: start.toISOString(), endsAt: end.toISOString(), expectedNewAssignment: true };
    comparison = [item("قرارداد", contract.label), item("آیتم قرارداد", String(rows[0].title)), item(equipment ? "تجهیز" : "پرسنل", resource.label),
      item("شروع", dateLabel(start)), item("پایان", dateLabel(end))];
    if (equipment) {
      const prior = await db.execute(sql`SELECT id FROM equipment_reservations WHERE contract_item_id=${itemId}::uuid AND equipment_id=${resource.id}::uuid LIMIT 1`);
      if (prior.rows.length) throw new ApiError(409, "این تجهیز قبلاً به این آیتم تخصیص داده شده است.");
      await db.transaction(tx => assertEquipmentScheduleAvailable(tx, resource.id, start, end));
      input.equipmentId = resource.id;
    } else {
      const wage = normalizeBusinessText(String(provided.wage)).replace(/[,٬]/g, "");
      if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(wage) || Number(wage) <= 0) throw new ApiError(422, "دستمزد توافق‌شده را به تومان وارد کنید.");
      const person = await db.execute(sql`SELECT id FROM studio_personnel WHERE id=${resource.id}::uuid AND employee_id IS NULL AND status='active'
        AND NOT EXISTS (SELECT 1 FROM studio_planning_personnel WHERE contract_item_id=${itemId}::uuid AND personnel_id=${resource.id}::uuid)`);
      if (!person.rows.length) throw new ApiError(409, "برای تغییر مجوز پروژه یا تخصیص موجود از برنامه‌ریزی سامانه استفاده کنید.");
      await db.transaction(tx => assertPersonnelScheduleAvailable(tx, resource.id, start, end));
      input.personnelId = resource.id;
      input.wageAmount = Number(wage);
      comparison.push(item("تعهد دستمزد", formatMoney(Number(wage))));
    }
  } else if (operation === "calendar_event_create") {
    const eventTypes = { "عکاسی": "shooting", "مشاوره": "consultation", "انتخاب عکس": "selection_session", "بازدید محل": "venue_visit", "تحویل": "delivery", "تعمیر": "maintenance" } as const;
    const label = normalizeBusinessText(String(provided.eventType)) as keyof typeof eventTypes;
    const eventType = Object.hasOwn(eventTypes, label) ? eventTypes[label] : undefined;
    if (!eventType) throw new ApiError(422, "نوع رویداد را از عکاسی، مشاوره، انتخاب عکس، بازدید محل، تحویل یا تعمیر انتخاب کنید.");
    const start = readCreationDate(String(provided.start));
    const end = readCreationDate(String(provided.end));
    if (start >= end) throw new ApiError(422, "زمان پایان باید پس از شروع باشد.");
    input = { title: provided.title, eventType, startTime: start.toISOString(), endTime: end.toISOString() };
    comparison = [item("عنوان رویداد", String(provided.title)), item("نوع", label), item("شروع", dateLabel(start)), item("پایان", dateLabel(end))];
  } else {
    const target = await resolveAIReference("customer", "مشتری", provided.customerId, provided.customerRef);
    const { rows } = await db.execute(sql`SELECT c.name, c.mobile FROM studio_customers s JOIN customers c ON c.id=s.customer_id WHERE s.id=${target.id}::uuid`);
    if (!rows[0]) throw new ApiError(404, "پروندهٔ مشتری پیدا نشد.");
    const customer = { customerName: String(rows[0].name), mobile: String(rows[0].mobile) };
    const date = readCreationDate(String(provided.date));
    comparison = [item("مشتری", customer.customerName), item("شماره همراه", customer.mobile), item("تاریخ و ساعت", dateLabel(date))];
    if (operation === "reservation_create") {
      const durationMinutes = provided.duration ? Number(normalizeBusinessText(String(provided.duration)).replace(/\s*دقیقه$/, "")) : undefined;
      if (durationMinutes !== undefined && (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440)) throw new ApiError(422, "مدت رزرو را به دقیقه وارد کنید.");
      const end = durationMinutes ? new Date(+date + durationMinutes * 60000) : null;
      const many = async (value: unknown, kind: "personnel" | "equipment") => typeof value === "string"
        ? Promise.all(value.split(/[،,]/).map(ref => resolveAIReference(kind, kind === "personnel" ? "پرسنل" : "تجهیز", undefined, ref.trim()))) : undefined;
      const [person, equipment, managers] = await Promise.all([
        provided.personnelRef ? resolveAIReference("personnel", "پرسنل", undefined, provided.personnelRef) : undefined,
        many(provided.equipmentRefs, "equipment"), many(provided.managerRefs, "personnel"),
      ]);
      await assertReservationTimeSlot(date, db, undefined, end);
      if (person || equipment?.length) {
        if (!end) throw new ApiError(422, "برای تخصیص پرسنل یا تجهیز، مدت رزرو را وارد کنید.");
        await db.transaction(tx => assertReservationResources(tx, person?.id ?? null, equipment?.map(entry => entry.id) ?? [], date, end));
      }
      input = { ...customer, title: provided.title, date: date.toISOString(), durationMinutes, notes: provided.notes, strictTimeSlot: true,
        ...(person ? { scheduledPersonnelId: person.id } : {}), ...(equipment ? { scheduledEquipmentIds: equipment.map(entry => entry.id) } : {}),
        ...(managers ? { managerPersonnelIds: managers.map(entry => entry.id) } : {}) };
      if (person) comparison.push(item("پرسنل برنامه", person.label));
      if (equipment) comparison.push(item("تجهیزات", equipment.map(entry => entry.label).join("، ")));
      if (managers) comparison.push(item("مدیران مجاز رزرو", managers.map(entry => entry.label).join("، ")));
      comparison.push(item("عنوان رزرو", String(provided.title)));
      if (end) comparison.push(item("پایان رزرو", dateLabel(end)));
    } else if (operation === "daily_visit_create") {
      const [visitItem] = await db.select().from(studioDailyVisitTitles).where(and(eq(studioDailyVisitTitles.title, String(provided.title)), eq(studioDailyVisitTitles.active, true))).limit(1);
      if (!visitItem || visitItem.mode !== "simple") throw new ApiError(422, "عنوان یکی از آیتم‌های ساده و فعال مراجعه را دقیق وارد کنید.");
      const resolved = resolveDailyVisitItem(visitItem, null, undefined);
      input = { ...customer, itemId: visitItem.id, date: date.toISOString(), expectedVisitPrice: resolved.price, title: resolved.title, notes: provided.notes };
      comparison.push(item("عنوان مراجعه", resolved.title), item("مبلغ فاکتور", formatMoney(resolved.price)), item("وجه دریافتی", "بدون دریافت وجه"));
    } else {
      const { type, fields } = await contractTypeSelection(String(provided.projectTypeRef));
      let suppliedMetadata: unknown = {};
      if (provided.metadataJson) {
        try { suppliedMetadata = JSON.parse(String(provided.metadataJson)); }
        catch { throw new ApiError(422, "فیلدهای اختصاصی قرارداد معتبر نیستند."); }
      }
      if (!suppliedMetadata || typeof suppliedMetadata !== "object" || Array.isArray(suppliedMetadata)) throw new ApiError(422, "فیلدهای اختصاصی قرارداد معتبر نیستند.");
      const typeMetadata = Object.fromEntries(fields.flatMap(field => {
        const value = (suppliedMetadata as Record<string, unknown>)[field.key];
        if (typeof value !== "string" || !value.trim()) return [];
        const dateValue = field.type === "date" ? parseReportDateParam(value) : null;
        return [[field.key, dateValue ? dateValue.toISOString() : field.type === "number" || field.type === "time" ? normalizeBusinessText(value) : value.trim()]];
      }));
      previewContractTypeMetadata(type.fieldSchema, typeMetadata);
      if (Boolean(provided.manualTitle) !== Boolean(provided.manualAmount))
        throw new ApiError(422, "عنوان و مبلغ قلم دستی را وارد کنید.");
      const { rawItems, subtotal, expectedCatalog } = await readContractDraftPricing(provided);
      const discount = contractDraftDiscount(provided, subtotal);
      const { items, total } = calculateContractPricing(rawItems, fixedMoney(discount));
      const totalText = total.toFixed(2);
      if (provided.expectedDeposit && moneyUnits(provided.expectedDeposit,"بیعانه")>moneyUnits(totalText,"مبلغ قرارداد"))
        throw new ApiError(422,"بیعانه از مبلغ نهایی قرارداد بیشتر است.","AI_DRAFT_DEPOSIT");
      const plan = parseContractPlan({
        expectedDeposit: provided.expectedDeposit ?? "0",
        dueDates: typeof provided.installmentDates === "string" ? parseInstallmentDates(provided.installmentDates) : [],
      }, totalText);
      const estimate = splitInstallments(totalText, plan.expectedDeposit, plan.dueDates);
      input = { ...customer, expectedCatalog: expectedCatalog.length ? expectedCatalog : undefined,
        projectTypeId: type.id, programDate: date.toISOString(), typeMetadata, items, discountAmount: fixedMoney(discount),
        proposedPaymentPlan: plan, executionLocation: provided.executionLocation, notes: provided.notes };
      comparison.push(item("نوع قرارداد", type.title), ...items.map((row, i) => item(`قلم ${i + 1}`, `${row.title} · ${formatMoney(row.unitPrice)}`)),
        ...fields.filter(field => Object.hasOwn(typeMetadata, field.key)).map(field => item(field.label, field.type === "date" ? dateLabel(new Date(typeMetadata[field.key])) : typeMetadata[field.key])),
        item("جمع پیش از تخفیف", formatMoney(fixedMoney(subtotal))), item("تخفیف", formatMoney(fixedMoney(discount))),
        item("مبلغ کل", formatMoney(total)), item("بیعانه موردانتظار", formatMoney(plan.expectedDeposit)),
        item("وجه دریافتی", formatMoney(0)), item("مانده پس از دریافت بیعانهٔ موردانتظار", formatMoney(fixedMoney(moneyUnits(totalText, "جمع قرارداد") - moneyUnits(plan.expectedDeposit, "بیعانه")))),
        ...estimate.map(row => item(row.title + " (پیشنهادی)", `${dateLabel(new Date(row.dueDate))} · ${planAmount(row.amount)}`)),
        item("وضعیت", "پیش‌قرارداد؛ بدون دریافت وجه"));
      if (provided.executionLocation) comparison.push(item("محل اجرا", String(provided.executionLocation)));
    }
    input.customerRevision = { studioId: target.id, ...customer };
  }
  if (provided.notes) comparison.push(item("یادداشت", String(provided.notes)));
  return { input, comparison, params };
}

export async function verifyCreationCustomer(input: Record<string, unknown>) {
  if (!input.customerRevision) return;
  const revision = input.customerRevision as { studioId: string; customerName: string; mobile: string };
  assertUuidWithMessage(revision.studioId);
  const [current] = await db.select({ name: customers.name, mobile: customers.mobile }).from(studioCustomers)
    .innerJoin(customers, eq(studioCustomers.customerId, customers.id)).where(eq(studioCustomers.id, revision.studioId)).limit(1);
  if (current?.name !== revision.customerName || current.mobile !== revision.mobile) throw new ApiError(409, "پروندهٔ مشتری پس از پیش‌نمایش تغییر کرده است. پیش‌نمایش تازه بگیرید.");
}
