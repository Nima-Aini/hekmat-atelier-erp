import { fixedMoney, moneyUnits, parseContractPlan, splitInstallments } from "@/lib/contractPaymentPlan";
import { approveContract, assertReservationTimeSlot } from "./studio/finalWorkflow";
import { requireStudioResourceAccess } from "./studio/access";
import { formatMoney } from "@/lib/dateUtils";
import { getCreationPreview, isCreation, readCreationDate, verifyCreationCustomer } from "./aiCreations";
import { assistantCustomerContact, createStudioCustomer, getStudioCustomerById } from "./studio/customerService";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { ApiError, assertUuidWithMessage } from "@/lib/apiError";
import { assertAIAdministrator, canAccessPermission, type EmployeeContext } from "@/services/access";
import type { CustomerProfileData } from "@/lib/customerProfile";
import { resolveAIReference } from "./aiReferences";
import type { AIProposalParameters, AIConfirmation, AIConfirmationStatus, AIFieldChange } from "@/lib/aiActionContract";
import { AIProposalValidationError, operationSchema, parseAIParameters } from "./aiProposalSchema";
import { logAuditEvent } from "@/services/audit";

type Module = Record<string, unknown>;
type Operation = { label: string; permission: string; method: "GET" | "POST" | "PUT" | "DELETE"; load: () => Promise<Module> };
// Every handler performs its normal session, project-scope and business validation again.
export const AI_OPERATIONS: Record<string, Operation> = {
  customer_read: { label: "مشاهده پرونده مشتری، پروژه‌ها و سوابق", permission: "studio.customers.view", method: "GET", load: () => import("@/app/api/atelier/customers/[id]/route") },
  contract_read: { label: "مشاهده جزئیات قرارداد", permission: "studio.contract.view", method: "GET", load: () => import("@/app/api/atelier/contracts/[id]/route") },
  projects_list: { label: "مشاهده پروژه‌ها", permission: "studio.view", method: "GET", load: () => import("@/app/api/studio/projects/route") },
  personnel_read: { label: "مشاهده پرونده پرسنل و سوابق دستمزد", permission: "studio.personnel.view", method: "GET", load: () => import("@/app/api/studio/personnel/[id]/route") },
  equipment_read: { label: "مشاهده تجهیز و رزروهای آن", permission: "studio.equipment.view", method: "GET", load: () => import("@/app/api/studio/equipment/[id]/route") },
  customers_list: { label: "مشاهده مشتریان", permission: "studio.customers.view", method: "GET", load: () => import("@/app/api/studio/customers/route") },
  customer_update: { label: "ویرایش مشتری", permission: "studio.customers.edit", method: "PUT", load: () => import("@/app/api/atelier/customers/[id]/route") },
  customer_task_update: { label: "ویرایش پیگیری مشتری", permission: "studio.planning.manage", method: "POST", load: () => import("@/app/api/atelier/customers/[id]/tasks/route") },
  installment_pay: { label: "ثبت دریافت قسط", permission: "studio.finance.manage", method: "POST", load: () => import("@/app/api/atelier/finance/installments/[id]/payments/route") },
  customer_task_create: { label: "افزودن کار مشتری", permission: "studio.planning.manage", method: "POST", load: () => import("@/app/api/atelier/customers/[id]/tasks/route") },
  contracts_list: { label: "مشاهده قراردادها", permission: "studio.contract.view", method: "GET", load: () => import("@/app/api/atelier/contracts/route") },
  contract_create: { label: "ثبت پیش‌قرارداد", permission: "studio.contract.create", method: "POST", load: () => import("@/app/api/atelier/contracts/route") },
  contract_update: { label: "ویرایش قرارداد", permission: "studio.contract.edit", method: "PUT", load: () => import("@/app/api/atelier/contracts/[id]/route") },
  contract_approve: { label: "تأیید قرارداد", permission: "studio.contract.approve", method: "POST", load: () => import("@/app/api/atelier/contracts/[id]/approve/route") },
  contract_delete_draft: { label: "حذف پیش‌قرارداد بدون سابقه مالی", permission: "studio.contract.delete_draft", method: "DELETE", load: () => import("@/app/api/atelier/contracts/[id]/route") },
  contract_cancel: { label: "ابطال قرارداد و برگشت حسابداری وجوه", permission: "studio.contract.cancel", method: "POST", load: () => import("@/app/api/atelier/contracts/[id]/cancellation/route") },
  reservation_read: { label: "مشاهده جزئیات رزرو", permission: "studio.reservations.view", method: "GET", load: () => import("@/app/api/atelier/reservations/[id]/route") },
  reservations_list: { label: "مشاهده رزروهای مجاز", permission: "studio.reservations.view", method: "GET", load: () => import("@/app/api/atelier/reservations/route") },
  reservation_create: { label: "ثبت رزرو", permission: "studio.reservations.create", method: "POST", load: () => import("@/app/api/atelier/reservations/route") },
  reservation_update: { label: "ویرایش رزرو", permission: "studio.reservations.edit", method: "PUT", load: () => import("@/app/api/atelier/reservations/[id]/route") },
  planning_list: { label: "مشاهده برنامه‌ریزی", permission: "studio.planning.view", method: "GET", load: () => import("@/app/api/atelier/planning/route") },
  planning_personnel_assign: { label: "تخصیص پرسنل به برنامه", permission: "studio.planning.manage", method: "POST", load: () => import("@/app/api/atelier/planning/[itemId]/personnel/route") },
  planning_equipment_assign: { label: "تخصیص تجهیز به برنامه", permission: "studio.planning.manage", method: "POST", load: () => import("@/app/api/atelier/planning/[itemId]/equipment/route") },
  planning_rental_create: { label: "ثبت اجاره تجهیز برنامه", permission: "studio.planning.manage", method: "POST", load: () => import("@/app/api/atelier/planning/[itemId]/rentals/route") },
  daily_visits_list: { label: "مشاهده مراجعات روزانه", permission: "studio.daily_visits.view", method: "GET", load: () => import("@/app/api/atelier/daily-visits/route") },
  daily_visit_create: { label: "ثبت مراجعه روزانه", permission: "studio.daily_visits.manage", method: "POST", load: () => import("@/app/api/atelier/daily-visits/route") },
  reports_read: { label: "مشاهده گزارش‌ها", permission: "studio.reports.view", method: "GET", load: () => import("@/app/api/studio/reports/route") },
  customer_create: { label: "ثبت مشتری", permission: "studio.customers.create", method: "POST", load: () => import("@/app/api/studio/customers/route") },
  calendar_event_create: { label: "ثبت رویداد تقویم", permission: "studio.production.manage", method: "POST", load: () => import("@/app/api/studio/calendar/route") },
  calendar_events_list: { label: "مشاهده رویدادهای تقویم", permission: "studio.calendar.view", method: "GET", load: () => import("@/app/api/studio/calendar/route") },
  calendar_read: { label: "مشاهده تقویم", permission: "studio.calendar.view", method: "GET", load: () => import("@/app/api/atelier/calendar/route") },
  personnel_list: { label: "مشاهده پرسنل", permission: "studio.personnel.view", method: "GET", load: () => import("@/app/api/studio/personnel/route") },
  personnel_update: { label: "ویرایش مشخصات پرسنل", permission: "studio.personnel.manage", method: "PUT", load: () => import("@/app/api/studio/personnel/[id]/route") },
  personnel_create: { label: "ثبت پرسنل", permission: "studio.personnel.manage", method: "POST", load: () => import("@/app/api/studio/personnel/route") },
  wage_pay: { label: "پرداخت دستمزد و کسر از حساب", permission: "studio.personnel.finance.pay", method: "POST", load: () => import("@/app/api/atelier/personnel/[id]/finance/[salaryId]/pay/route") },
  equipment_list: { label: "مشاهده تجهیزات", permission: "studio.equipment.view", method: "GET", load: () => import("@/app/api/studio/equipment/route") },
  equipment_create: { label: "ثبت تجهیز", permission: "studio.equipment.manage", method: "POST", load: () => import("@/app/api/studio/equipment/route") },
  equipment_update: { label: "ویرایش تجهیز", permission: "studio.equipment.manage", method: "PUT", load: () => import("@/app/api/studio/equipment/[id]/route") },
  finance_read: { label: "مشاهده مرکز مالی", permission: "studio.finance.view", method: "GET", load: () => import("@/app/api/atelier/finance/route") },
  receipt_create: { label: "ثبت دریافت در سیستم مالی", permission: "studio.finance.create_receipt", method: "POST", load: () => import("@/app/api/atelier/finance/receipts/route") },
  expense_create: { label: "ثبت هزینه در سیستم مالی", permission: "studio.finance.create_expense", method: "POST", load: () => import("@/app/api/atelier/finance/expenses/route") },
  settings_read: { label: "مشاهده تنظیمات", permission: "settings.view", method: "GET", load: () => import("@/app/api/atelier/settings/route") },
  settings_update: { label: "ویرایش تنظیمات", permission: "settings.manage", method: "PUT", load: () => import("@/app/api/atelier/settings/route") },
};

const deliberateConfirmation = "تأیید عملیات";
const highRiskConsequences: Record<string, string> = {
  installment_pay: "دریافت ثبت و همزمان ماندهٔ فاکتور، قسط و حساب مالی به‌روزرسانی می‌شود.",
  contract_approve: "تأیید قرارداد می‌تواند تعهد مالی و فاکتور ایجاد کند.",
  contract_delete_draft: "پیش‌قرارداد پس از بررسی وابستگی‌های مالی حذف می‌شود.",
  contract_cancel: "ابطال قرارداد وضعیت قرارداد، تعهدات و سندهای برگشت حسابداری را تغییر می‌دهد.",
  wage_pay: "پرداخت دستمزد در حساب مالی ثبت می‌شود و مانده تعهد دستمزد تغییر می‌کند.",
  receipt_create: "دریافت در حساب مالی ثبت می‌شود و ممکن است مانده فاکتور را تغییر دهد.",
  planning_rental_create: "نیاز به اجاره و برآورد مالی ثبت می‌شود. وجهی پرداخت نمی‌شود.",
  planning_personnel_assign: "تخصیص پرسنل تعهد دستمزد ثبت می‌کند. وجهی پرداخت نمی‌شود.",
  daily_visit_create: "فاکتور مراجعه ثبت می‌شود و دریافت وجه انجام نمی‌شود.",
  expense_create: "هزینه ثبت می‌شود و در صورت انتخاب پرداخت، از مانده حساب مالی کسر خواهد شد.",
};

type Parameters = AIProposalParameters;
export function isAIReadOperation(operation: string) {
  return Object.hasOwn(AI_OPERATIONS, operation) && AI_OPERATIONS[operation].method === "GET";
}

export async function availableAIOperations(actor: EmployeeContext) {
  assertAIAdministrator(actor);
  const allowed = await Promise.all(Object.entries(AI_OPERATIONS).map(async ([operation, item]) => operationSchema(operation) && await canAccessPermission(actor, item.permission) ? { operation, label: item.label, mutation: item.method !== "GET" } : null));
  return allowed.flatMap(item => item ? [item] : []);
}
async function authorize(actor: EmployeeContext, operation: string) {
  assertAIAdministrator(actor);
  const tool = Object.hasOwn(AI_OPERATIONS, operation) ? AI_OPERATIONS[operation] : undefined;
  if (!tool || !await canAccessPermission(actor, tool.permission)) throw new ApiError(403, "این عملیات برای دستیار شما مجاز نیست.");
  return tool;
}
async function dispatch(tool: Operation, parameters: Parameters) {
  const handlers = await tool.load();
  const handler = handlers[tool.method] as ((req: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>) | undefined;
  if (!handler) throw new ApiError(400, "این عملیات در برنامه پشتیبانی نمی‌شود.");
  const url = new URL("http://atelier.internal/api/ai/operation");
  for (const [key, value] of Object.entries(parameters.query || {})) url.searchParams.set(key, String(value));
  const input = { ...parameters.input };
  if (tool === AI_OPERATIONS.customer_update && Object.hasOwn(input, "notes")) {
    input.customerNotes = input.notes;
    delete input.notes;
  }
  const request = new NextRequest(url, { method: tool.method, headers: { "Content-Type": "application/json" }, ...(tool.method !== "GET" ? { body: JSON.stringify(input) } : {}) });
  const response = await handler(request, { params: Promise.resolve({ ...parameters.params, ...(parameters.targetId ? { id: parameters.targetId } : {}) }) });
  const result = await response.json();
  if (!response.ok || result.success === false) {
    const message = result.error === "شناسه ارسالی معتبر نیست."
      ? `یکی از شناسه‌های لازم برای «${tool.label}» نامعتبر است. پیشنهاد را با مشخصات دقیق رکورد دوباره بسازید.`
      : result.error || "عملیات انجام نشد.";
    throw new ApiError(response.status >= 400 ? response.status : 400, message, result.code || "AI_OPERATION_HANDLER_REJECTED");
  }
  return result;
}
const customerPreviewLabels = {
  name: "نام مشتری",
  mobile: "شماره همراه",
  phone: "تلفن دوم",
  email: "ایمیل",
  storeName: "نام مجموعه",
  city: "شهر",
  region: "منطقه",
  postalCode: "کد پستی",
  address: "آدرس",
  notes: "یادداشت مشتری",
} as const;

async function prepareCustomerUpdate(tool: Operation, parameters: Parameters) {
  assertUuidWithMessage(parameters.targetId);
  const { profile } = await dispatch({ ...tool, method: "GET" }, { targetId: parameters.targetId }) as { profile: CustomerProfileData };
  const customer = profile.customer;
  const comparison: Array<{ field: string; before: string | null; after: string | null }> = [];
  const input: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parameters.input || {})) {
    if (!Object.hasOwn(customerPreviewLabels, key)) throw new ApiError(400, "این فیلد در پیش‌نمایش ویرایش مشتری پشتیبانی نمی‌شود.");
    const field = key as keyof typeof customerPreviewLabels;
    if (value !== null && typeof value !== "string") throw new ApiError(400, "مقدار پیشنهادی معتبر نیست.");
    const after = value?.trim() || null;
    if (field === "name" && (!after || after.length > 200)) throw new ApiError(400, "نام مشتری معتبر نیست.");
    if (field === "mobile" && (!after || after.length !== 11 || !/^09[0-9]+$/.test(after))) throw new ApiError(400, "شماره همراه معتبر نیست.");
    if (field === "email" && after && (after.length > 254 || !/^[^@ ]+@[^@ ]+[.][^@ ]+$/.test(after))) throw new ApiError(400, "ایمیل معتبر نیست.");
    if (after && after.length > 2000) throw new ApiError(400, "مقدار پیشنهادی بیش از حد طولانی است.");
    const before = customer[field] ?? null;
    if (before === after) continue;
    comparison.push({ field: customerPreviewLabels[field], before, after });
    input[field] = after;
  }
  if (!comparison.length) throw new ApiError(400, "پیشنهاد شامل تغییری در پرونده مشتری نیست.");
  return {
    comparison,
    input: { ...input, expectedRevision: { customer: customer.updatedAt, studio: customer.studio.updatedAt } },
  };
}

const profileEdits: Record<string, { resultKey: string; fields: Record<string, string>; required: string[] }> = {
  contract_update: {
    resultKey: "contract",
    fields: { notes: "یادداشت قرارداد", executionLocation: "محل اجرا", programDate: "شروع برنامه", programEndDate: "پایان برنامه", termsAndConditions: "شرایط قرارداد" },
    required: [],
  },
  reservation_update: {
    resultKey: "reservation",
    fields: { title: "عنوان رزرو", date: "تاریخ و ساعت رزرو", notes: "یادداشت رزرو" },
    required: ["title"],
  },
  equipment_update: {
    resultKey: "equipment",
    fields: { title: "عنوان تجهیز", category: "دسته", brand: "برند", model: "مدل", serialNumber: "شماره سریال", notes: "یادداشت" },
    required: ["title", "category"],
  },
  personnel_update: {
    resultKey: "personnel",
    fields: { fullName: "نام پرسنل", primaryRole: "نقش کاری", portfolioUrl: "پیوند نمونه‌کار", notes: "یادداشت" },
    required: ["fullName", "primaryRole"],
  },
};

async function prepareRecordUpdate(tool: Operation, parameters: Parameters, config: (typeof profileEdits)[string]) {
  assertUuidWithMessage(parameters.targetId);
  const record = (await dispatch({ ...tool, method: "GET" }, { targetId: parameters.targetId }))[config.resultKey];
  if (typeof record?.updatedAt !== "string") throw new ApiError(409, "نسخه رکورد برای پیش‌نمایش قابل بررسی نیست.");
  const comparison: Array<{ field: string; before: string | null; after: string | null }> = [];
  const input: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parameters.input || {})) {
    if (!Object.hasOwn(config.fields, key) || (value !== null && typeof value !== "string")) throw new ApiError(400, "فیلد پیشنهادی قابل ویرایش نیست.");
    if (config.resultKey === "contract" && ["programDate","programEndDate"].includes(key) && typeof value === "string") {
      const next = readCreationDate(value).toISOString();
      if (record[key] === next) continue;
      const date = (value: string) => new Date(value).toLocaleString("fa-IR", {timeZone:"Asia/Tehran"});
      input[key] = next;
      comparison.push({ field: config.fields[key], before: record[key] ? date(record[key]) : null, after: date(next) });
      continue;
    }
    if (config.resultKey === "reservation" && key === "date" && typeof value === "string") {
      const next = readCreationDate(value);
      if (record.reservedAt === next.toISOString()) continue;
      const until = record.reservedUntil ? new Date(+next + (+new Date(record.reservedUntil) - +new Date(record.reservedAt))) : null;
      await assertReservationTimeSlot(next, db, parameters.targetId, until);
      const local = new Intl.DateTimeFormat("fa-IR", { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Tehran" });
      comparison.push({ field: config.fields[key], before: local.format(new Date(record.reservedAt)), after: local.format(next) });
      input.date = next.toISOString();
      input.strictTimeSlot = true;
      continue;
    }
    const after = value?.trim() || null;
    if ((!after && config.required.includes(key)) || (after && after.length > (key === "title" && config.resultKey === "reservation" ? 180 : 2000))) throw new ApiError(400, "مقدار پیشنهادی معتبر نیست.");
    const before = typeof record[key] === "string" ? record[key] : null;
    if (before === after) continue;
    comparison.push({ field: config.fields[key], before, after });
    input[key] = after;
  }
  if (config.resultKey === "contract" && (input.programDate || input.programEndDate)
      && +new Date(String(input.programEndDate ?? record.programEndDate)) <= +new Date(String(input.programDate ?? record.programDate)))
    throw new ApiError(422, "پایان برنامه باید پس از شروع باشد.");
  if (!comparison.length) throw new ApiError(400, "پیشنهاد شامل تغییری در رکورد نیست.");
  const reservationDefaults = config.resultKey === "reservation"
    ? { title: record.title, date: record.reservedAt, customerName: record.customerName, mobile: record.mobile, notes: record.notes }
    : {};
  return { comparison, input: { ...reservationDefaults, ...input, expectedRevision: record.updatedAt } };
}

const targetKinds = {
  customer_read: "customer", customer_update: "customer", customer_task_create: "customer", customer_task_update: "customer", installment_pay: "contract",
  contract_read: "contract", contract_update: "contract", contract_approve: "contract",
  contract_delete_draft: "contract", contract_cancel: "contract",
  reservation_read: "reservation", reservation_update: "reservation",
  personnel_read: "personnel", personnel_update: "personnel", wage_pay: "personnel",
  equipment_read: "equipment", equipment_update: "equipment",
} as const;

async function resolveOperationParameters(operation: string, parameters: Parameters) {
  const { targetRef, targetDate, ...resolved } = parameters;
  let targetLabel: string | null = null;
  let accountLabel: string | null = null;
  if (Object.hasOwn(targetKinds, operation)) {
    const target = await resolveAIReference(targetKinds[operation as keyof typeof targetKinds], operationSchema(operation)?.target || "رکورد هدف", parameters.targetId, targetRef, targetDate);
    resolved.targetId = target.id;
    targetLabel = target.label;
  } else if (resolved.targetId) {
    throw new ApiError(400, "این عملیات به شناسه رکورد هدف نیاز ندارد.", "AI_UNEXPECTED_TARGET");
  }
  const params = { ...resolved.params };
  if (Object.hasOwn(params, "id")) {
    throw new ApiError(400, "شناسه رکورد هدف را در targetId بفرستید.", "AI_DUPLICATE_TARGET");
  }
  if (operation === "wage_pay") {
    if (params.salaryId !== undefined) assertUuidWithMessage(params.salaryId, "شناسه دستمزد باید از پرونده پرسنل انتخاب شود.", "AI_SALARY_ID_INVALID");
    const { rows } = await db.execute(sql`SELECT id FROM personnel_salary_records WHERE personnel_id=${resolved.targetId}::uuid AND voided_at IS NULL AND payment_status <> 'paid' ${params.salaryId ? sql`AND id=${params.salaryId}::uuid` : sql``} LIMIT 2`);
    if (!rows.length) throw new ApiError(404, "دستمزد پرداخت‌نشده برای این پرسنل پیدا نشد.", "AI_SALARY_NOT_FOUND");
    if (rows.length > 1) throw new ApiError(409, "این فرد چند دستمزد پرداخت‌نشده دارد. دستمزد موردنظر را از پروندهٔ پرسنل مشخص کنید.", "AI_SALARY_AMBIGUOUS");
    params.salaryId = String(rows[0].id);
  }
  const input = { ...resolved.input };
  if (operation === "receipt_create" || operation === "wage_pay" || (operation === "expense_create" && input.paid) || input.accountId || input.accountRef) {
    const account = await resolveAIReference("account", "حساب مالی", input.accountId, input.accountRef);
    input.accountId = account.id;
    accountLabel = account.label;
    targetLabel ??= accountLabel;
  }
  delete input.accountRef;
  if (operation === "receipt_create" && input.sourceType !== "manual") {
    const kind = input.sourceType === "contract" ? "contract" : input.sourceType === "daily_visit" ? "visit" : input.sourceType === "reservation" ? "reservation" : null;
    if (!kind) throw new ApiError(400, "نوع منبع دریافت را مشخص کنید.", "AI_RECEIPT_SOURCE_REQUIRED");
    const source = await resolveAIReference(kind, "منبع دریافت", input.sourceId, input.sourceRef);
    input.sourceId = source.id;
    targetLabel = source.label;
  }
  delete input.sourceRef;
  if (operation === "expense_create") {
    const { rows } = await db.execute(sql`SELECT title FROM atelier_expense_categories WHERE code=${String(input.category)} AND active=true`);
    if (!rows.length) throw new ApiError(422, "دستهٔ هزینه پیدا نشد. کد یکی از دسته‌های فعال را مشخص کنید.", "AI_EXPENSE_CATEGORY_NOT_FOUND");
  }
  if (input.projectId) input.projectId = (await resolveAIReference("project", "پروژه مالی", input.projectId)).id;
  if (input.studioProjectId) input.studioProjectId = (await resolveAIReference("studioProject", "پروژه آتلیه", input.studioProjectId)).id;
  if (operation === "receipt_create" && input.sourceType === "manual" && input.customerId) {
    input.customerId = (await resolveAIReference("coreCustomer", "پرونده مالی مشتری", input.customerId)).id;
  }
  return { resolved: { ...resolved, params, input }, targetLabel, accountLabel };
}

function validateOperationProposal(operation: string, parameters: unknown): Parameters {
  try {
    return parseAIParameters(operation, parameters);
  } catch (error) {
    if (!(error instanceof AIProposalValidationError)) throw error;
    console.warn("ai.operation_schema_rejected", { reason: error.reason });
    const message = error.reason === "unsupported_operation"
      ? "این عملیات در دستیار پشتیبانی نمی‌شود. آن را از صفحهٔ مربوط در سامانه انجام دهید."
      : error.reason === "required_field"
        ? `برای ادامه، لطفاً ${error.label} را مشخص کنید.`
        : `پیشنهاد نیازمند اصلاح است. مقدار «${error.label}» را بررسی کنید.`;
    throw new ApiError(422, message, error.reason === "unsupported_operation" ? "AI_OPERATION_UNSUPPORTED" : error.reason === "required_field" ? "AI_INFORMATION_REQUIRED" : "AI_PROPOSAL_NEEDS_REVISION");
  }
}

async function prepareSettingsUpdate(tool: Operation, parameters: Parameters) {
  const { config, revision } = await dispatch({ ...tool, method: "GET" }, {});
  const identity = config?.identity && typeof config.identity === "object" && !Array.isArray(config.identity) ? config.identity : {};
  const labels = { name: "نام آتلیه", phone: "تلفن آتلیه", address: "آدرس آتلیه", printInfo: "اطلاعات سربرگ" } as const;
  const comparison: AIFieldChange[] = [];
  for (const [key, value] of Object.entries(parameters.input ?? {})) {
    const field = key as keyof typeof labels;
    const before = typeof identity[field] === "string" ? identity[field] : null;
    const after = typeof value === "string" ? value : null;
    if (before !== after) comparison.push({ field: labels[field], before, after });
  }
  if (!comparison.length) throw new ApiError(422, "پیشنهاد شامل تغییری در اطلاعات آتلیه نیست.", "AI_NO_CHANGES");
  return { comparison, input: { config: { ...config, identity: { ...identity, ...parameters.input } }, expectedRevision: revision } };
}

function creationComparison(operation: string, input: Record<string, unknown>, accountLabel: string | null): AIFieldChange[] | null {
  if (operation === "customer_task_create") {
    if (input.date && !Number.isFinite(Date.parse(String(input.date)))) {
      throw new ApiError(422, "تاریخ خدمت معتبر نیست. تاریخ و ساعت دقیق را مشخص کنید.", "AI_TASK_DATE_INVALID");
    }
    return [{ field: "خدمت جدید", before: null, after: String(input.title) },
      ...(input.date ? [{ field: "زمان سررسید", before: null, after: String(input.date) }] : []),
      ...(input.notes ? [{ field: "یادداشت", before: null, after: String(input.notes) }] : [])];
  }
  if (["receipt_create", "expense_create", "wage_pay"].includes(operation)) {
    const direction = operation === "receipt_create" ? "+" : operation === "expense_create" && !input.paid ? "" : "−";
    return [
      ...(input.title ? [{ field: "عنوان سند", before: null, after: String(input.title) }] : []),
      { field: direction ? "گردش حساب (تومان)" : "هزینه ثبت‌شده (بدون پرداخت)", before: "۰", after: `${direction}${Number(input.amount).toLocaleString("fa-IR")}` },
      ...(accountLabel ? [{ field: "حساب مالی", before: null, after: accountLabel }] : []),
      ...(input.category ? [{ field: "دسته هزینه", before: null, after: String(input.category) }] : []),
      ...(input.paymentMethod ? [{ field: "روش ثبت", before: null, after: String(input.paymentMethod) }] : []),
      ...(input.notes ? [{ field: "یادداشت", before: null, after: String(input.notes) }] : []),
    ];
  }
  return null;
}

export async function prepareAIOperation(actor: EmployeeContext, operation: string, proposal: unknown) {
  const tool = await authorize(actor, operation);
  if (JSON.stringify(proposal)?.length > 30000) throw new ApiError(400, "حجم درخواست بیش از حد مجاز است.");
  const proposalParameters = validateOperationProposal(operation, proposal);
  const { resolved: parameters, targetLabel, accountLabel } = await resolveOperationParameters(operation, proposalParameters);
  if (tool.method === "GET") {
    const query = { ...parameters.query };
    for (const field of ["limit", "pageSize"]) {
      const requested = Number(query[field] ?? 20);
      query[field] = String(Number.isInteger(requested) && requested > 0 ? Math.min(requested, 20) : 20);
    }
    return { result: await dispatch(tool, { ...parameters, query }) };
  }
  const confirmationId = randomUUID();
  // Never persist credentials or accept arbitrary external destinations.
  if (/password|secret|token|api.?key/i.test(JSON.stringify(parameters))) throw new ApiError(400, "اطلاعات محرمانه را فقط در فرم امن تنظیمات وارد کنید.");
  const change = operation === "customer_update"
    ? await prepareCustomerUpdate(tool, parameters)
    : operation === "settings_update" ? await prepareSettingsUpdate(tool, parameters)
    : Object.hasOwn(profileEdits, operation) ? await prepareRecordUpdate(tool, parameters, profileEdits[operation]) : null;
  let preview: Record<string, unknown> | null = null;
  let cancellationChanges: AIFieldChange[] | null = null;
  if (operation === "contract_cancel") {
    const data = await dispatch({ ...tool, method: "GET" }, parameters);
    preview = data.preview;
    if (preview?.status !== "signed" || !["issued", "corrected"].includes(String(preview.invoiceStatus)) ||
        typeof preview.token !== "string" || String(parameters.input?.reason ?? "").length < 3) {
      throw new ApiError(422, "برای ابطال، قرارداد تأییدشده با فاکتور معتبر و دلیل ابطال لازم است.");
    }
    const resource = await requireStudioResourceAccess("contract", String(parameters.targetId), "studio.contract.cancel");
    if (!await canAccessPermission(actor, "studio.finance.refund", resource.owner.coreProjectId)) throw new ApiError(403, "دسترسی برگشت وجه وجود ندارد.");
    cancellationChanges = [
      { field: "وضعیت قرارداد", before: "تأییدشده", after: "باطل‌شده" },
      { field: "مانده فاکتور", before: formatMoney(Number(preview.remaining)), after: formatMoney(0) },
      { field: "برگشت حسابداری دریافت‌ها", before: null, after: formatMoney(Number(preview.received)) },
      { field: "دلیل", before: null, after: String(parameters.input?.reason) },
    ];
  }
  if (isCreation(operation) && !actor.permissions.has("*")) throw new ApiError(403, "ایجاد سراسری با دستیار به دسترسی کامل مدیر نیاز دارد.");
  const creation = isCreation(operation) ? await getCreationPreview(operation, parameters.input ?? {}) : null;
  let approval: { comparison: AIFieldChange[]; input: Record<string, unknown> } | null = null;
  if (operation === "contract_approve") {
    assertUuidWithMessage(parameters.targetId);
    await requireStudioResourceAccess("contract", parameters.targetId, "studio.contract.approve");
    const { contract } = await dispatch(AI_OPERATIONS.contract_read, { targetId: parameters.targetId });
    if (contract?.status !== "draft" || typeof contract.updatedAt !== "string" || !Array.isArray(contract.items) || !contract.items.length) {
      throw new ApiError(422, "فقط پیش‌قرارداد دارای آیتم قابل تأیید است.");
    }
    if (!Object.hasOwn(contract, "depositAmount") || Number(contract.depositAmount) !== 0) throw new ApiError(422, "پیش‌قرارداد دارای بیعانه را از صفحهٔ قرارداد تأیید کنید.");
    const amount = Number(contract.totalAmount);
    if (!Number.isFinite(amount)) throw new ApiError(422, "برای تأیید باید مبلغ قرارداد قابل مشاهده باشد.");
    const plan = contract.typeMetadata?.__paymentPlan ? parseContractPlan(contract.typeMetadata.__paymentPlan, String(contract.totalAmount)) : null;
    const request = parameters.input ?? {};
    let receipt: { amount: string; accountId: string; method: string } | undefined;
    if (request.depositReceipt !== undefined) {
      const confirmed = fixedMoney(moneyUnits(request.depositReceipt, "مبلغ دریافت بیعانه"));
      if (!plan || confirmed !== plan.expectedDeposit || Number(confirmed) <= 0) throw new ApiError(422, "مبلغ دریافت باید با بیعانهٔ موردانتظار قرارداد یکسان باشد.");
      if (typeof request.accountId !== "string" || typeof request.paymentMethod !== "string") throw new ApiError(422, "حساب و روش دریافت را صریحاً مشخص کنید.");
      if (!await canAccessPermission(actor, "studio.finance.create_receipt")) throw new ApiError(403, "دسترسی ثبت دریافت وجود ندارد.");
      receipt = { amount: confirmed, accountId: request.accountId, method: request.paymentMethod };
    } else if (request.accountId || request.paymentMethod) throw new ApiError(422, "برای ثبت دریافت، مبلغ بیعانه را صریحاً مشخص کنید.");
    const paid = receipt?.amount ?? "0";
    const schedule = splitInstallments(String(contract.totalAmount), paid, plan?.dueDates ?? []);
    approval = { input: { expectedRevision: contract.updatedAt, expectedAmount: contract.totalAmount, receipt, schedule }, comparison: [
      { field: "وضعیت", before: "پیش‌قرارداد", after: "تأییدشده" },
      { field: "فاکتور", before: "بدون فاکتور", after: formatMoney(amount) },
      { field: "بیعانهٔ موردانتظار", before: null, after: formatMoney(plan?.expectedDeposit ?? 0) },
      { field: "وجه دریافتی", before: null, after: receipt ? `${formatMoney(paid)} · ${accountLabel} · ${({cash:"نقدی",pos:"کارت‌خوان",bank_transfer:"واریز بانکی",card_transfer:"کارت‌به‌کارت",online:"آنلاین",other:"سایر"})[receipt.method as "cash"]}` : "بدون دریافت وجه" },
      { field: "مانده", before: null, after: formatMoney(fixedMoney(moneyUnits(contract.totalAmount, "مبلغ") - moneyUnits(paid, "دریافت"))) },
      ...schedule.map(row => ({ field: row.title, before: null, after: `${new Date(row.dueDate).toLocaleDateString("fa-IR", {timeZone:"Asia/Tehran"})} · ${formatMoney(row.amount)}` })),
    ] };
  }
  let extra: { input: Record<string, unknown>; comparison: AIFieldChange[]; targetId?: string } | undefined;
  if (operation === "customer_task_update") {
    const proposed = parameters.input ?? {};
    const { rows } = await db.execute(sql`SELECT id,title,status,notes,due_date,updated_at FROM studio_customer_tasks
      WHERE studio_customer_id=${parameters.targetId}::uuid AND lower(trim(title))=lower(${String(proposed.taskRef)}) LIMIT 2`);
    if (rows.length !== 1) throw new ApiError(422, "عنوان یکتای پیگیری مشتری را مشخص کنید.");
    const before = rows[0];
    const fields = { title: ["عنوان", "title"], notes: ["یادداشت","notes"], date: ["موعد","due_date"], status: ["وضعیت","status"] } as const;
    const values: Record<string, unknown> = {};
    const comparison: AIFieldChange[] = [];
    for (const [key, [label, column]] of Object.entries(fields)) {
      if (!Object.hasOwn(proposed, key)) continue;
      const value = key === "date" && proposed.date ? readCreationDate(String(proposed.date)).toISOString() : proposed[key];
      const old = before[column] instanceof Date ? before[column].toISOString() : before[column] ?? null;
      if (old === value) continue;
      values[key] = value;
      comparison.push({ field: label, before: old === null ? null : String(old), after: value === null ? null : String(value) });
    }
    if (!comparison.length) throw new ApiError(422, "تغییری برای پیگیری مشخص نشده است.");
    extra = { input: { ...values, id: before.id, expectedRevision: new Date(String(before.updated_at)).toISOString() }, comparison };
  }
  if (operation === "installment_pay") {
    assertUuidWithMessage(parameters.targetId);
    await requireStudioResourceAccess("contract", parameters.targetId, "studio.finance.manage");
    const proposed = parameters.input ?? {};
    if (!proposed.accountId || !await canAccessPermission(actor, "studio.finance.create_receipt")) throw new ApiError(403, "دسترسی ثبت دریافت یا حساب انتخابی در دسترس نیست.");
    const title = String(proposed.installmentRef);
    const { rows } = await db.execute(sql`SELECT i.id, i.title, i.amount - COALESCE((
      SELECT SUM(a.amount) FROM studio_installment_allocations a JOIN studio_project_payments sp ON sp.id=a.studio_payment_id
        JOIN payments p ON p.id=sp.payment_id WHERE a.installment_id=i.id AND p.status='completed' AND sp.voided_at IS NULL
    ),0) AS balance FROM studio_installments i JOIN studio_contracts r ON r.id=i.contract_id
      WHERE r.id=${parameters.targetId}::uuid AND r.status='signed' AND lower(trim(i.title))=lower(${title}) LIMIT 2`);
    if (rows.length !== 1) throw new ApiError(422, "عنوان یکتای قسط قرارداد را وارد کنید.");
    const amount = moneyUnits(proposed.amount, "مبلغ دریافت");
    const balance = moneyUnits(rows[0].balance, "ماندهٔ قسط");
    if (amount <= BigInt(0) || amount > balance) throw new ApiError(422, "مبلغ دریافت از ماندهٔ قسط بیشتر است.");
    extra = { targetId: String(rows[0].id), input: { amount: fixedMoney(amount), expectedInstallmentBalance: fixedMoney(balance), accountId: proposed.accountId, paymentMethod: proposed.paymentMethod }, comparison: [
      { field: String(rows[0].title), before: formatMoney(fixedMoney(balance)), after: formatMoney(fixedMoney(balance-amount)) },
      { field: "وجه دریافتی", before: null, after: `${formatMoney(fixedMoney(amount))} · ${accountLabel}` },
    ] };
  }
  const comparison = change?.comparison ?? creation?.comparison ?? approval?.comparison ?? extra?.comparison ?? cancellationChanges ?? creationComparison(operation, parameters.input ?? {}, accountLabel);
  const stored = { ...parameters, ...(extra?.targetId ? {targetId: extra.targetId} : {}), ...(creation?.params ? { params: creation.params } : {}), input: { ...(change?.input ?? creation?.input ?? approval?.input ?? extra?.input ?? parameters.input), ...(preview ? { token: preview.token, confirmed: true } : {}), idempotencyKey: `ai:${confirmationId}` } };
  await db.transaction(async tx => {
    await tx.execute(sql`INSERT INTO atelier_ai_actions(id, actor_id, operation, target_id, parameters, expires_at) VALUES (${confirmationId}::uuid, ${actor.employeeId}::uuid, ${operation}, ${parameters.targetId || null}, ${JSON.stringify(stored)}::jsonb, now() + interval '10 minutes')`);
    await logAuditEvent("AI_OPERATION_PREPARED", "ai_operation", confirmationId, { operation, target: parameters.targetId || null }, { userId: actor.employeeId, employeeId: actor.employeeId, userName: actor.employeeName }, tx);
  });
  const confirmation: AIConfirmation & { id: string } = { id: confirmationId, confirmationId, targetLabel: targetLabel ?? (operation === "settings_update" ? "اطلاعات آتلیه" : null), label: tool.label, targetId: parameters.targetId || null, amount: preview?.received ?? parameters.input?.amount ?? null, parameters: { input: change || creation ? undefined : parameters.input }, preview: preview ? Object.fromEntries(Object.entries(preview).filter(([key]) => key !== "token")) : null, comparison, requiredPhrase: highRiskConsequences[operation] ? deliberateConfirmation : null, consequences: highRiskConsequences[operation] || "با تأیید، تغییر از مسیر ثبت و اعتبارسنجی برنامه اعمال می‌شود." };
  return { confirmation };
}
export async function cancelAIOperation(actor: EmployeeContext, id: unknown) {
  assertAIAdministrator(actor);
  assertUuidWithMessage(id, "شناسه تأیید معتبر نیست. پیشنهاد تازه‌ای تهیه کنید.", "AI_CONFIRMATION_ID_INVALID");
  await db.transaction(async tx => {
    const cancelled = await tx.execute(sql`UPDATE atelier_ai_actions SET status='cancelled', updated_at=now() WHERE id=${id}::uuid AND actor_id=${actor.employeeId}::uuid AND status='pending' AND expires_at > now() RETURNING id, operation`);
    if (!cancelled.rows.length) throw new ApiError(409, "این پیشنهاد دیگر قابل لغو نیست.", "AI_CONFIRMATION_UNAVAILABLE");
    await logAuditEvent("AI_OPERATION_CANCELLED", "ai_operation", id, { operation: cancelled.rows[0].operation }, { userId: actor.employeeId, employeeId: actor.employeeId, userName: actor.employeeName }, tx);
  });
}

async function verifyCommittedAction(operation: string, tool: Operation, parameters: Parameters, result: Record<string, any>) {
  const input = parameters.input ?? {};
  if (operation === "planning_rental_create") {
    const id: unknown = result.rental?.id;
    assertUuidWithMessage(id);
    const { rows } = await db.execute(sql`SELECT r.id FROM rental_equipment r
      LEFT JOIN atelier_expense_sources s ON s.source_id=r.id AND s.source_type='rental' LEFT JOIN expenses e ON e.id=s.expense_id
      WHERE r.id=${id}::uuid AND r.contract_item_id=${String(parameters.params?.itemId)}::uuid
        AND r.item_title=${String(input.itemTitle)} AND r.rental_company=${String(input.supplierName)}
        AND r.pickup_date=${String(input.neededAt)}::timestamp AND r.return_date=${String(input.returnAt)}::timestamp
        AND r.rental_cost=${String(input.estimatedCost)}::numeric AND r.status='planned'
        AND COALESCE(e.amount,0)=r.rental_cost AND COALESCE(e.paid_amount,0)=0`);
    return rows.length === 1;
  }
  if (operation === "planning_equipment_assign") {
    const id: unknown = result.reservation?.id;
    assertUuidWithMessage(id);
    const { rows } = await db.execute(sql`SELECT id FROM equipment_reservations WHERE id=${id}::uuid
      AND contract_item_id=${String(parameters.params?.itemId)}::uuid AND equipment_id=${String(input.equipmentId)}::uuid
      AND reserved_from=${String(input.startsAt)}::timestamp AND reserved_to=${String(input.endsAt)}::timestamp AND status='reserved'`);
    return rows.length === 1;
  }
  if (operation === "planning_personnel_assign") {
    const id: unknown = result.assignment?.id;
    assertUuidWithMessage(id);
    const { rows } = await db.execute(sql`SELECT p.id FROM studio_planning_personnel p JOIN atelier_expense_sources s
      ON s.source_id=p.salary_record_id AND s.source_type='personnel_wage' JOIN expenses e ON e.id=s.expense_id
      WHERE p.id=${id}::uuid AND p.contract_item_id=${String(parameters.params?.itemId)}::uuid AND p.personnel_id=${String(input.personnelId)}::uuid
        AND p.starts_at=${String(input.startsAt)}::timestamp AND p.ends_at=${String(input.endsAt)}::timestamp
        AND p.status='active' AND e.amount=${Number(input.wageAmount)}::numeric AND e.paid_amount=0`);
    return rows.length === 1;
  }
  if (operation === "calendar_event_create") {
    const eventId: unknown = result.event?.id;
    assertUuidWithMessage(eventId);
    const { rows } = await db.execute(sql`SELECT id FROM studio_calendar_events WHERE id=${eventId}::uuid
      AND title=${String(input.title)} AND event_type=${String(input.eventType)}
      AND start_time=${String(input.startTime)}::timestamp AND end_time=${String(input.endTime)}::timestamp`);
    return rows.length === 1;
  }
  if (operation === "daily_visit_create") {
    const visitId: unknown = result.visit?.id;
    assertUuidWithMessage(visitId);
    const { rows } = await db.execute(sql`SELECT v.id FROM studio_daily_visits v JOIN invoices i ON i.id=v.invoice_id
      WHERE v.id=${visitId}::uuid AND v.title=${String(input.title)} AND v.visit_date=${String(input.date)}::timestamp
        AND i.grand_total=${Number(input.expectedVisitPrice)}::numeric AND i.paid_amount=0 AND i.status='issued'`);
    return rows.length === 1;
  }
  if (operation === "personnel_create" || operation === "equipment_create") {
    const entity = operation === "personnel_create" ? "personnel" : "equipment";
    const record = result[entity];
    assertUuidWithMessage(record?.id);
    const detail = AI_OPERATIONS[entity === "personnel" ? "personnel_read" : "equipment_read"];
    const { [entity]: saved } = await dispatch(detail, { targetId: record.id });
    return entity === "personnel"
      ? saved?.fullName === input.fullName && saved.mobile === input.mobile && saved.primaryRole === input.primaryRole && !saved.employeeId
      : saved?.title === input.title && saved.category === input.category && saved.code === record.code;
  }
  if (operation === "contract_cancel") {
    const { contract } = await dispatch(AI_OPERATIONS.contract_read, { targetId: parameters.targetId });
    assertUuidWithMessage(contract?.invoiceId);
    const { rows } = await db.execute(sql`SELECT id FROM invoices WHERE id=${contract.invoiceId}::uuid AND status='cancelled' AND paid_amount=0 AND balance_due=0`);
    return contract.status === "cancelled" && contract.financialStatus === "reversed" && rows.length === 1;
  }
  if (operation === "contract_approve") {
    const { contract } = await dispatch(AI_OPERATIONS.contract_read, { targetId: parameters.targetId });
    assertUuidWithMessage(contract?.invoiceId);
    const { rows } = await db.execute(sql`SELECT id FROM invoices WHERE id=${contract.invoiceId}::uuid
      AND grand_total=${String(input.expectedAmount)}::numeric AND paid_amount=${(input.receipt as {amount: string} | undefined)?.amount ?? "0"}::numeric AND status='issued'`);
    if (contract.status !== "signed" || rows.length !== 1) return false;
    const receipt = input.receipt as { amount: string; accountId: string; method: string } | undefined;
    if (receipt) {
      const allocations = await db.execute(sql`SELECT p.id FROM payments p JOIN payment_allocations a ON a.payment_id=p.id
        WHERE a.invoice_id=${contract.invoiceId}::uuid AND p.status='completed' AND p.account_id=${receipt.accountId}::uuid
          AND p.payment_method=${receipt.method} AND p.amount=${receipt.amount}::numeric AND a.allocated_amount=p.amount`);
      if (allocations.rows.length !== 1) return false;
    }
    if (!Array.isArray(input.schedule)) return true;
    const installments = await db.execute(sql`SELECT amount,to_char(due_date, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS due_date FROM studio_installments WHERE contract_id=${contract.id}::uuid ORDER BY position`);
    return installments.rows.length === input.schedule.length && input.schedule.every((row, i) =>
      Number(installments.rows[i].amount) === Number(row.amount) && installments.rows[i].due_date === row.dueDate);
  }
  if (operation === "customer_create") {
    assertUuidWithMessage(result.customer?.id);
    const saved = await getStudioCustomerById(result.customer.id);
    return saved.name === input.name && saved.mobile === input.mobile && (saved.phone ?? null) === (input.phone ?? null);
  }
  if (operation === "contract_create" || operation === "reservation_create") {
    const isContract = operation === "contract_create";
    const entity = isContract ? "contract" : "reservation";
    const record = result[entity];
    assertUuidWithMessage(record?.id);
    const detail = AI_OPERATIONS[isContract ? "contract_read" : "reservation_read"];
    const { [entity]: saved } = await dispatch(detail, { targetId: record.id });
    if (isContract) return saved?.id === record.id && saved.contractNumber === record.contractNumber
      && Number(saved.totalAmount) === Number(record.totalAmount) && Number(saved.discountAmount) === Number(input.discountAmount ?? 0) && saved.status === record.status && !saved.invoiceId && Number(saved.depositAmount) === 0
      && JSON.stringify(saved.typeMetadata?.__paymentPlan ?? null) === JSON.stringify(record.typeMetadata?.__paymentPlan ?? null)
      && new Date(saved.programDate).toISOString() === input.programDate;
    if (!(saved?.title === input.title && saved.customerName === input.customerName && saved.mobile === input.mobile
      && new Date(saved.reservedAt).toISOString() === input.date
      && (input.durationMinutes ? +new Date(saved.reservedUntil) - +new Date(saved.reservedAt) === Number(input.durationMinutes) * 60000 : !saved.reservedUntil))) return false;
    const { rows } = await db.execute(sql`SELECT assigned_personnel_id FROM studio_reservations WHERE id=${record.id}::uuid`);
    if ((rows[0]?.assigned_personnel_id ?? null) !== (input.scheduledPersonnelId ?? null)) return false;
    const equipment = await db.execute(sql`SELECT equipment_id FROM equipment_reservations WHERE studio_reservation_id=${record.id}::uuid`);
    const managers = await db.execute(sql`SELECT personnel_id FROM reservation_managers WHERE reservation_id=${record.id}::uuid`);
    return equipment.rows.map(row => row.equipment_id).sort().join() === [...new Set((input.scheduledEquipmentIds as string[] | undefined) ?? [])].sort().join()
      && managers.rows.map(row => row.personnel_id).sort().join() === [...new Set((input.managerPersonnelIds as string[] | undefined) ?? [])].sort().join();

  }
  if (operation === "customer_update" || Object.hasOwn(profileEdits, operation)) {
    const saved = await dispatch({ ...tool, method: "GET" }, { targetId: parameters.targetId });
    const fields = operation === "customer_update" ? customerPreviewLabels : profileEdits[operation].fields;
    const record = operation === "customer_update" ? saved.profile?.customer : saved[profileEdits[operation].resultKey];
    return Boolean(record) && Object.keys(fields).every(key => !Object.hasOwn(input, key) || (record[key === "date" && operation === "reservation_update" ? "reservedAt" : key] ?? null) === input[key]);
  }
  if (operation === "settings_update") {
    const saved = await dispatch({ ...tool, method: "GET" }, {});
    const expected = (input.config as { identity: Record<string, unknown> }).identity;
    return Object.entries(expected).every(([key, value]) => saved.config?.identity?.[key] === value);
  }
  if (operation === "customer_task_update") {
    const { rows } = await db.execute(sql`SELECT title,notes,status,due_date FROM studio_customer_tasks WHERE id=${String(input.id)}::uuid AND studio_customer_id=${parameters.targetId}::uuid`);
    return rows.length === 1 && ["title","notes","status","date"].every(key => {
      if (!Object.hasOwn(input,key)) return true;
      if (key !== "date") return rows[0][key] === input[key];
      return rows[0].due_date ? new Date(String(rows[0].due_date)).toISOString() === input.date : input.date === null;
    });
  }
  if (operation === "installment_pay") {
    const id = result.payment?.id;
    assertUuidWithMessage(id);
    const { rows } = await db.execute(sql`SELECT p.id FROM studio_installment_allocations a JOIN studio_project_payments sp ON sp.id=a.studio_payment_id
      JOIN payments p ON p.id=sp.payment_id WHERE a.studio_payment_id=${id}::uuid AND a.installment_id=${parameters.targetId}::uuid
      AND p.account_id=${String(input.accountId)}::uuid AND a.amount=${String(input.amount)}::numeric AND p.status='completed'`);
    return rows.length === 1;
  }
  if (operation === "customer_task_create") {
    const taskId: unknown = result.task?.id;
    assertUuidWithMessage(taskId, "شناسهٔ خدمت ثبت‌شده قابل بررسی نیست.");
    const { rows } = await db.execute(sql`SELECT id FROM studio_customer_tasks WHERE id=${taskId}::uuid AND studio_customer_id=${parameters.targetId}::uuid AND title=${String(input.title)}`);
    return rows.length === 1;
  }
  if (operation === "expense_create") {
    const expenseId: unknown = result.result?.expense?.id;
    assertUuidWithMessage(expenseId, "شناسهٔ هزینهٔ ثبت‌شده قابل بررسی نیست.");
    const { rows } = await db.execute(sql`SELECT id FROM expenses WHERE id=${expenseId}::uuid AND amount=${Number(input.amount)}::numeric AND status='posted'`);
    if (rows.length !== 1) return false;
    if (!input.paid) return true;
  }
  if (["receipt_create", "expense_create", "wage_pay"].includes(operation)) {
    const paymentId: unknown = operation === "receipt_create" ? result.payment?.id : result.result?.payment?.id;
    assertUuidWithMessage(paymentId, "شناسهٔ ثبت مالی قابل بررسی نیست.");
    const { rows } = await db.execute(sql`SELECT id FROM payments WHERE id=${paymentId}::uuid AND account_id=${String(input.accountId)}::uuid AND amount=${Number(input.amount)}::numeric AND status='completed'`);
    return rows.length === 1;
  }
  return false;
}

export async function executeAIOperation(actor: EmployeeContext, id: unknown, confirmed: unknown, phrase?: unknown) {
  assertAIAdministrator(actor);
  assertUuidWithMessage(id, "شناسه تأیید معتبر نیست. پیشنهاد تازه‌ای تهیه کنید.", "AI_CONFIRMATION_ID_INVALID");
  if (confirmed !== true) throw new ApiError(400, "تأیید صریح عملیات الزامی است.");
  if (phrase !== deliberateConfirmation) {
    const pending = await db.execute(sql`SELECT operation FROM atelier_ai_actions WHERE id=${id}::uuid AND actor_id=${actor.employeeId}::uuid AND status='pending' AND expires_at > now()`);
    const operation = pending.rows[0]?.operation;
    if (typeof operation === "string" && Object.hasOwn(highRiskConsequences, operation)) {
      throw new ApiError(400, "برای این عملیات باید عبارت تأیید را وارد کنید.", "AI_DELIBERATE_CONFIRMATION_REQUIRED");
    }
  }
  const claimed = await db.execute(sql`UPDATE atelier_ai_actions SET status='processing', updated_at=now() WHERE id=${id}::uuid AND actor_id=${actor.employeeId}::uuid AND status='pending' AND expires_at > now() RETURNING operation, parameters, target_id`);
  const row = claimed.rows[0] as { operation: string; parameters: Parameters; target_id: string | null } | undefined;
  if (!row) {
    const { rows } = await db.execute(sql`SELECT status, expires_at <= now() AS expired FROM atelier_ai_actions WHERE id=${id}::uuid AND actor_id=${actor.employeeId}::uuid`);
    const previous = rows[0];
    if (previous?.status === "succeeded") throw new ApiError(409, "این عملیات قبلاً انجام شده است.", "AI_CONFIRMATION_ALREADY_EXECUTED");
    if (previous?.status === "pending" && previous.expired) throw new ApiError(409, "زمان تأیید عملیات به پایان رسیده است. پیشنهاد تازه‌ای بسازید.", "AI_CONFIRMATION_EXPIRED");
    if (previous?.status === "cancelled") throw new ApiError(409, "این پیشنهاد لغو شده است.", "AI_CONFIRMATION_CANCELLED");
    if (previous?.status === "failed") throw new ApiError(409, "اجرای قبلی ناموفق بود. وضعیت رکورد را بررسی و پیشنهاد تازه‌ای تهیه کنید.", "AI_CONFIRMATION_FAILED");
    if (previous?.status === "processing") throw new ApiError(409, "نتیجهٔ عملیات هنوز ثبت نشده است. پیش از درخواست دوباره، رکورد را بررسی کنید.", "AI_CONFIRMATION_PROCESSING");
    throw new ApiError(409, "این تأییدیه پیدا نشد یا به حساب شما تعلق ندارد.", "AI_CONFIRMATION_UNAVAILABLE");
  }
  const context = { userId: actor.employeeId, employeeId: actor.employeeId, userName: actor.employeeName };
  let result: Record<string, unknown>;
  let tool: Operation;
  try {
    tool = await authorize(actor, row.operation);
    if (!operationSchema(row.operation)) throw new ApiError(422, "این پیشنهاد دیگر در دستیار قابل اجرا نیست.", "AI_OPERATION_UNSUPPORTED");
    if (row.operation === "settings_update" && !Object.hasOwn(row.parameters.input ?? {}, "expectedRevision")) throw new ApiError(409, "برای تنظیمات پیش‌نمایش تازه‌ای تهیه کنید.", "AI_PREVIEW_REQUIRED");
    if ((row.operation === "customer_update" || Object.hasOwn(profileEdits, row.operation)) && !row.parameters.input?.expectedRevision) throw new ApiError(409, "برای این درخواست پیش‌نمایش تازه‌ای تهیه کنید.");
    await logAuditEvent("AI_OPERATION_STARTED", "ai_operation", id, { operation: row.operation, target: row.target_id, correlationId: id }, context);
    if (isCreation(row.operation)) await verifyCreationCustomer(row.parameters.input ?? {});
    if (row.operation === "customer_create") {
      const input = row.parameters.input ?? {};
      const customer = await db.transaction(async tx => {
        const second = await assistantCustomerContact(input.phone, tx);
        return createStudioCustomer({ name: String(input.name), mobile: String(input.mobile), phone: second?.phone }, tx, false, true);
      });
      result = { customer };
    } else if (row.operation === "contract_approve") {
      const contractId = row.parameters.targetId;
      assertUuidWithMessage(contractId);
      const expectedRevision = row.parameters.input?.expectedRevision;
      if (typeof expectedRevision !== "string") throw new ApiError(409, "پیش‌نمایش تازه بگیرید.");
      const resource = await requireStudioResourceAccess("contract", contractId, "studio.contract.approve");
      result = { contract: await approveContract(resource.actor, contractId, { expectedRevision, receipt: row.parameters.input?.receipt as { amount: string; accountId: string; method: string } | undefined }) };
    } else {
      if (row.operation === "installment_pay" && !await canAccessPermission(actor, "studio.finance.create_receipt")) throw new ApiError(403, "دسترسی ثبت دریافت وجود ندارد.");
      result = await dispatch(tool, row.parameters);
    }
  } catch (error) {
    await db.execute(sql`UPDATE atelier_ai_actions SET status='failed', updated_at=now() WHERE id=${id}::uuid`);
    await logAuditEvent("AI_OPERATION_FAILED", "ai_operation", id, { operation: row.operation, target: row.target_id, correlationId: id, code: error instanceof ApiError ? error.code || `HTTP_${error.status}` : "AI_OPERATION_FAILED" }, context);
    throw error;
  }
  let verified = false;
  try {
    verified = await verifyCommittedAction(row.operation, tool, row.parameters, result);
  } catch {
    console.warn("ai.action_verification_unavailable", { confirmationId: id, operation: row.operation });
  }
  try {
    await db.transaction(async tx => {
      await tx.execute(sql`UPDATE atelier_ai_actions SET status='succeeded', result=${JSON.stringify(result)}::jsonb, updated_at=now() WHERE id=${id}::uuid`);
      await logAuditEvent(verified ? "AI_OPERATION_SUCCEEDED" : "AI_OPERATION_VERIFICATION_INCOMPLETE", "ai_operation", id, { operation: row.operation, target: row.target_id, correlationId: id, verified }, context, tx);
    });
  } catch {
    console.error("ai.action_result_recording_failed", { confirmationId: id, operation: row.operation });
    throw new ApiError(503, "عملیات اجرا شد، اما ثبت نتیجه در تاریخچه انجام نشد. پیش از تکرار، رکورد را بررسی کنید.", "AI_RESULT_RECORDING_FAILED");
  }
  if (!verified) throw new ApiError(409, "سامانه اجرای عملیات را ثبت کرد، اما نتیجه در بازخوانی تأیید نشد. رکورد را بررسی کنید و عملیات را تکرار نکنید.", "AI_RESULT_VERIFICATION_INCOMPLETE");
  const summary = row.operation === "contract_create" ? `پیش‌قرارداد ${String((result.contract as { contractNumber: string }).contractNumber)} ثبت شد.`
    : undefined;
  return { result, outcome: { label: tool.label, verified, summary } };
}

export async function getAIOperationStatus(actor: EmployeeContext, id: unknown): Promise<AIConfirmationStatus> {
  assertAIAdministrator(actor);
  assertUuidWithMessage(id, "شناسه تأیید معتبر نیست. پیشنهاد تازه‌ای تهیه کنید.", "AI_CONFIRMATION_ID_INVALID");
  const { rows } = await db.execute(sql`
    SELECT a.status, a.expires_at <= now() AS expired,
      EXISTS (SELECT 1 FROM audit_logs l WHERE l.entity_id = a.id AND l.entity_type = 'ai_operation'
        AND l.actor_employee_id = a.actor_id AND l.action = 'AI_OPERATION_SUCCEEDED') AS verified
    FROM atelier_ai_actions a WHERE a.id = ${id}::uuid AND a.actor_id = ${actor.employeeId}::uuid
  `);
  const row = rows[0];
  if (!row) throw new ApiError(404, "این تأییدیه برای حساب شما پیدا نشد.", "AI_CONFIRMATION_UNAVAILABLE");
  if (row.status === "succeeded") return row.verified ? "verified" : "unverified";
  if (row.status === "pending") return row.expired ? "expired" : "pending";
  if (row.status === "processing" || row.status === "cancelled" || row.status === "failed") return row.status;
  throw new ApiError(503, "وضعیت عملیات در دسترس نیست.", "AI_CONFIRMATION_STATUS_UNAVAILABLE");
}
