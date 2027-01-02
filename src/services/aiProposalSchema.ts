import type { AIProposalParameters } from "@/lib/aiActionContract";

type Field = { label: string; type: "string" | "number" | "boolean"; required?: boolean; nullable?: boolean; values?: string[]; limit?: number; internal?: boolean };
type OperationSchema = { target?: string; dated?: boolean; input?: Record<string, Field>; query?: Record<string, Field>; params?: Record<string, Field> };
const str = (label: string, limit = 200, nullable = false): Field => ({ label, type: "string", limit, nullable });
const req = (label: string, limit = 200): Field => ({ ...str(label, limit), required: true });
const choice = (label: string, values: string[]): Field => ({ ...req(label), values });
const identifier = (label: string): Field => ({ ...str(label), internal: true });
const amount: Field = { label: "مبلغ به تومان", type: "number", required: true };
const note = str("یادداشت", 2000, true);
const dateRange = { from: str("از تاریخ"), to: str("تا تاریخ") };
const paging = { search: str("جست‌وجو"), page: str("شماره صفحه"), pageSize: str("تعداد در صفحه") };
const sourceFields = {
  sourceType: choice("نوع دریافت", ["manual", "contract", "daily_visit", "reservation"]),
  sourceRef: str("شماره قرارداد یا عنوان منبع دریافت"),
  sourceId: identifier("شناسه منبع دریافت"),
};
const assignmentFields = { contractRef: req("شماره قرارداد"), itemRef: req("عنوان آیتم قرارداد"), resourceRef: req("نام تجهیز یا پرسنل"),
  start: req("تاریخ و ساعت شروع", 100), end: req("تاریخ و ساعت پایان", 100) };
const accountFields = { accountRef: str("نام دقیق یا کد حساب"), accountId: identifier("شناسه حساب") };
const paymentMethod: Field = { ...str("روش دریافت یا پرداخت"), values: ["card_transfer", "cash", "pos", "bank_transfer", "online", "other"] };

export const AI_OPERATION_SCHEMAS: Readonly<Record<string, OperationSchema>> = {
  customer_read: { target: "مشتری" }, customers_list: { query: paging },
  contract_read: { target: "قرارداد" }, contracts_list: { query: { status: str("وضعیت قرارداد") } },
  projects_list: { query: { ...paging, status: str("وضعیت پروژه") } },
  reservation_read: { target: "رزرو", dated: true }, reservations_list: {},
  personnel_read: { target: "پرسنل" }, personnel_list: { query: { ...paging, status: str("وضعیت"), primaryRole: str("نقش کاری") } },
  equipment_read: { target: "تجهیز" }, equipment_list: { query: { ...paging, category: str("دسته"), healthStatus: str("وضعیت سلامت"), locationType: str("محل تجهیز") } },
  planning_equipment_assign: { input: assignmentFields },
  planning_personnel_assign: { input: { ...assignmentFields, wage: req("دستمزد توافق‌شده به تومان", 32) } },
  planning_rental_create: { input: { contractRef: req("شماره قرارداد"), itemRef: req("عنوان آیتم قرارداد"), itemTitle: req("نام تجهیز اجاره‌ای", 160),
    supplierName: req("نام اجاره‌دهنده", 180), start: req("تاریخ و ساعت تحویل تجهیز", 100), end: req("تاریخ و ساعت بازگشت تجهیز", 100),
    estimatedCost: req("برآورد هزینهٔ اجاره به تومان", 60), notes: note } },
  planning_list: {}, daily_visits_list: { query: { ...paging, ...dateRange, payment: str("وضعیت پرداخت") } },
  reports_read: {}, calendar_read: {}, calendar_events_list: { query: { from: str("شروع بازه به قالب ISO 8601"), to: str("پایان بازه به قالب ISO 8601") } },
  finance_read: { query: { reportFrom: str("از تاریخ"), reportTo: str("تا تاریخ"), reportPaymentType: str("نوع تراکنش") } },
  settings_read: {},
  settings_update: { input: { name: str("نام آتلیه"), phone: str("تلفن آتلیه", 50, true), address: str("آدرس آتلیه", 2000, true), printInfo: str("اطلاعات سربرگ", 2000, true) } },
  calendar_event_create: { input: { title: req("عنوان رویداد", 180), start: req("تاریخ و ساعت شروع", 100), end: req("تاریخ و ساعت پایان", 100), eventType: req("نوع رویداد", 80) } },
  daily_visit_create: { input: { customerRef: str("نام یا شماره مشتری"), customerId: identifier("شناسه مشتری"), title: req("عنوان یا آیتم فعال مراجعه", 180), date: req("تاریخ و ساعت مراجعه", 100), notes: note } },
  customer_create: { input: { name: req("نام مشتری", 180), mobile: req("شماره تماس اول", 32), phone: str("شماره تماس دوم", 32) } },
  reservation_create: { input: {
    title: req("عنوان رزرو", 180), customerRef: str("نام یا شماره مشتری"), customerId: identifier("شناسه مشتری"), date: req("تاریخ و ساعت رزرو", 100), duration: str("مدت رزرو به دقیقه", 32), personnelRef: str("پرسنل رزرو"), equipmentRefs: str("نام تجهیزات رزرو جدا با ویرگول", 500), managerRefs: str("مدیران رزرو جدا با ویرگول", 500), notes: note,
  } },
  contract_create: { input: {
    customerRef: str("نام یا شماره مشتری"), customerId: identifier("شناسه مشتری"), projectTypeRef: req("نوع قرارداد"), itemRef: str("نام خدمت یا پکیج", 600), catalogIds: {...str("شناسه‌های کاتالوگ",400),internal:true}, manualTitle: str("عنوان قلم دستی", 160), manualAmount: str("قیمت قلم دستی به تومان", 60), discount: str("تخفیف ثابت به تومان", 60), discountPercent: str("درصد تخفیف", 12), expectedDeposit: str("بیعانه موردانتظار به تومان", 60), installmentDates: str("تاریخ صریح هر قسط به ترتیب، جداشده با ویرگول", 900), metadataJson: { ...str("فیلدهای اختصاصی قرارداد", 6000), internal: true },
    date: req("تاریخ و ساعت برنامه", 100), executionLocation: str("محل اجرا", 2000, true), notes: note,
  } },
  customer_update: { target: "مشتری", input: {
    name: str("نام مشتری"), mobile: str("شماره همراه", 11), phone: str("تلفن دوم", 200, true),
    email: str("ایمیل", 254, true), storeName: str("نام مجموعه", 200, true), city: str("شهر", 200, true),
    region: str("منطقه", 200, true), postalCode: str("کد پستی", 200, true), address: str("آدرس", 2000, true), notes: note,
  } },
  contract_approve: { target: "پیش‌قرارداد", input: { ...accountFields, paymentMethod, depositReceipt: str("مبلغ بیعانه‌ای که صریحاً درخواست ثبت دریافت آن شده است", 60) } },
  contract_cancel: { target: "قرارداد", input: { reason: req("دلیل ابطال", 2000) } },
  contract_update: { target: "قرارداد", input: { notes: note, executionLocation: str("محل اجرا", 2000, true), programDate: str("تاریخ و ساعت شروع برنامه", 100), programEndDate: str("تاریخ و ساعت پایان برنامه", 100), termsAndConditions: str("شرایط قرارداد", 2000, true) } },
  reservation_update: { target: "رزرو", dated: true, input: { title: str("عنوان رزرو", 180), date: str("تاریخ و ساعت جدید رزرو", 100), notes: note } },
  personnel_create: { input: { fullName: req("نام کامل پرسنل", 180), mobile: req("شماره همراه", 32), primaryRole: req("نقش کاری", 80) } },
  equipment_create: { input: { title: req("نام تجهیز", 180), category: req("دستهٔ تجهیز", 80) } },
  personnel_update: { target: "پرسنل", input: { fullName: str("نام پرسنل"), primaryRole: str("نقش کاری"), portfolioUrl: str("پیوند نمونه‌کار", 2000, true), notes: note } },
  equipment_update: { target: "تجهیز", input: {
    title: str("عنوان تجهیز"), category: str("دسته"), brand: str("برند", 200, true),
    model: str("مدل", 200, true), serialNumber: str("شماره سریال", 200, true), notes: note,
  } },
  customer_task_create: { target: "مشتری", input: { title: req("عنوان خدمت یا پیگیری", 180), notes: note, date: str("زمان سررسید به قالب ISO 8601", 40, true) } },
  customer_task_update: { target: "مشتری", input: { taskRef: req("عنوان پیگیری موجود", 180), title: str("عنوان جدید", 180),
    status: { ...choice("وضعیت پیگیری", ["pending", "done", "cancelled"]), required: false }, notes: note, date: str("موعد پیگیری", 100, true) } },
  installment_pay: { target: "قرارداد", input: { ...accountFields, amount, installmentRef: req("عنوان دقیق قسط یا شماره قسط"), paymentMethod: { ...paymentMethod, required: true } } },
  receipt_create: { input: { ...accountFields, ...sourceFields, amount, title: str("عنوان دریافت آزاد"), paymentMethod, notes: note } },
  expense_create: { input: { ...accountFields, amount, title: req("عنوان هزینه"), category: req("کد دستهٔ هزینه"), paid: { label: "پرداخت شده", type: "boolean", required: true }, notes: note } },
  wage_pay: { target: "پرسنل", params: { salaryId: identifier("شناسه دستمزد") }, input: { ...accountFields, amount, paymentMethod, notes: note } },
};

export function operationSchema(name: string) {
  return Object.hasOwn(AI_OPERATION_SCHEMAS, name) ? AI_OPERATION_SCHEMAS[name] : undefined;
}

export class AIProposalValidationError extends Error {
  constructor(public readonly reason: string, public readonly label: string) {
    super(reason);
  }
}
const invalid = (reason: string, label: string): never => { throw new AIProposalValidationError(reason, label); };
function object(value: unknown, label: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid("object_expected", label);
  return value as Record<string, unknown>;
}
function present(value: unknown, label: string, limit = 200) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > limit) return invalid("text_expected", label);
  return value.trim();
}
function fieldValues(value: unknown, fields: Record<string, Field>, label: string, model: boolean) {
  const data = value === undefined ? {} : object(value, label);
  for (const key of Object.keys(data)) {
    if (!Object.hasOwn(fields, key) || (model && fields[key].internal)) invalid("extra_field", label);
  }
  for (const [key, field] of Object.entries(fields)) {
    const item = data[key];
    if (item === undefined && !field.required) continue;
    if (item === undefined) invalid("required_field", field.label);
    if (item === null && field.nullable) continue;
    if (field.type === "string") {
      const clean = present(item, field.label, field.limit);
      if (field.values && !field.values.includes(clean)) invalid("unsupported_value", field.label);
    } else if (field.type === "number") {
      if (typeof item !== "number" || !Number.isFinite(item) || item <= 0 || item >= 1e13) invalid("positive_amount_expected", field.label);
    } else if (typeof item !== "boolean") invalid("boolean_expected", field.label);
  }
  return Object.fromEntries(Object.entries(data).map(([key, item]) => [key, typeof item === "string" ? item.trim() : item]));
}

export function parseAIParameters(operation: string, value: unknown, model = false): AIProposalParameters {
  const spec = operationSchema(operation);
  if (!spec) return invalid("unsupported_operation", "نوع عملیات");
  const data = object(value, "جزئیات پیشنهاد");
  const allowed = [
    ...(spec.target ? ["targetRef", ...(!model ? ["targetId"] : [])] : []),
    ...(spec.dated ? ["targetDate"] : []),
    ...(spec.input ? ["input"] : []),
    ...(spec.params && !model ? ["params"] : []),
    ...(spec.query ? ["query"] : []),
  ];
  if (Object.keys(data).some(key => !allowed.includes(key))) invalid("extra_field", "جزئیات پیشنهاد");
  const targetId = data.targetId === undefined ? undefined : present(data.targetId, "شناسه رکورد هدف", 36);
  const targetRef = data.targetRef === undefined ? undefined : present(data.targetRef, spec.target ?? "رکورد هدف");
  const targetDate = data.targetDate === undefined ? undefined : present(data.targetDate, "تاریخ رزرو", 32);
  if (spec.target && !targetId && !targetRef) invalid("required_field", spec.target);
  if (targetId && targetRef) invalid("conflicting_reference", spec.target ?? "رکورد هدف");
  const input = spec.input ? fieldValues(data.input, spec.input, "فیلدهای عملیات", model) : undefined;
  if (spec.input && operation !== "contract_approve" && (!input || !Object.keys(input).length)) invalid("required_field", "مقدار جدید");
  if (input) {
    if ((operation === "receipt_create" || operation === "wage_pay" || (operation === "expense_create" && input.paid)) && !input.accountRef && !input.accountId) invalid("required_field", "نام یا کد حساب مالی");
    if (operation === "receipt_create" && input.sourceType !== "manual" && !input.sourceRef && !input.sourceId) invalid("required_field", "شماره یا عنوان منبع دریافت");
    if (operation === "receipt_create" && input.sourceType === "manual" && !input.title) invalid("required_field", "عنوان دریافت آزاد");
  }
  const params = spec.params && !model ? fieldValues(data.params, spec.params, "پارامتر مسیر", model) as Record<string, string> : undefined;
  const query = spec.query ? fieldValues(data.query, spec.query, "فیلتر جست‌وجو", model) as Record<string, string> : undefined;
  return {
    ...(targetId !== undefined ? { targetId } : {}),
    ...(targetRef !== undefined ? { targetRef } : {}),
    ...(targetDate !== undefined ? { targetDate } : {}),
    ...(params !== undefined ? { params } : {}),
    ...(input !== undefined ? { input } : {}),
    ...(query !== undefined ? { query } : {}),
  };
}

const schemaObject = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const textSchema = (description: string) => ({ type: "string", description });
function schemaFields(fields: Record<string, Field>) {
  const entries = Object.entries(fields).filter(([, field]) => !field.internal);
  return schemaObject(Object.fromEntries(entries.map(([key, field]) => [key, {
    type: field.nullable ? [field.type, "null"] : field.type,
    description: field.label + (field.required ? "" : ". فیلد را فقط در صورت اشاره در درخواست فعلی وارد کن. مقدار null فقط برای درخواست صریح پاک‌کردن است."),
    ...(field.values ? { enum: field.values } : {}),
    ...(field.type === "number" ? { minimum: 0.01, maximum: 9999999999999 } : {}),
  }])), entries.filter(([, field]) => field.required).map(([key]) => key));
}
export const aiIntentSchema = (names: string[]) => schemaObject({
  operation: { type: "string", enum: ["none", ...names] },
  reply: textSchema("پاسخ یا پرسش تکمیلی فارسی"),
}, ["operation", "reply"]);

export function aiDetailSchema(operation: string) {
  const spec = operationSchema(operation);
  if (!spec) return invalid("unsupported_operation", "نوع عملیات");
  const properties: Record<string, unknown> = {};
  if (spec.target) properties.targetRef = textSchema(`نام دقیق یا شماره ثبت شدهٔ ${spec.target}، بدون UUID`);
  if (spec.dated) properties.targetDate = textSchema("تاریخ رزرو، شمسی یا میلادی، اگر کاربر مشخص کرده است");
  if (spec.input) properties.input = schemaFields(spec.input);
  if (spec.query) properties.query = schemaFields(spec.query);
  return schemaObject({ reply: textSchema("پاسخ کوتاه یا پرسش تکمیلی فارسی"), parameters: { anyOf: [
    schemaObject(properties, [...(spec.target ? ["targetRef"] : []), ...(spec.input && operation !== "contract_approve" ? ["input"] : [])]), { type: "null" },
  ] } }, ["reply", "parameters"]);
}

function json(text: string) {
  if (text.length > 30_000) return invalid("payload_too_large", "پاسخ مدل");
  try { return object(JSON.parse(text), "پاسخ مدل"); }
  catch (error) { if (error instanceof AIProposalValidationError) throw error; return invalid("invalid_json", "پاسخ مدل"); }
}
export function parseAIIntent(text: string, names: string[]) {
  const data = json(text);
  if (Object.keys(data).some(key => key !== "operation" && key !== "reply")) invalid("extra_field", "پاسخ مدل");
  const operation = present(data.operation, "نوع عملیات");
  if (operation !== "none" && !names.includes(operation)) invalid("unsupported_operation", "نوع عملیات");
  return { operation, reply: present(data.reply, "پاسخ مدل", 12000) };
}
export function parseAIDetail(text: string, operation: string) {
  const data = json(text);
  if (Object.keys(data).some(key => key !== "parameters" && key !== "reply")) invalid("extra_field", "پاسخ مدل");
  const reply = present(data.reply, "پاسخ مدل", 12000);
  return { reply, parameters: data.parameters === null ? null : parseAIParameters(operation, data.parameters, true) };
}
