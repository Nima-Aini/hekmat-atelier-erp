import { contractCustomerFields, financialCustomerField, isCustomCustomerField, normalizeCustomCustomerValue } from "@/lib/contractCustomerFields";
import { readOfficialTemplate } from "./officialTemplate";
import { checkedOfficialInput, checkedOfficialRange, createOfficialRevision, lockedOfficialConfig, prepareOfficialContract, readVerifiedInitialReceipt, reserveOfficialSerial } from "./officialContract";
import { isIssuedContractStatus, normalizeSerial, officialPresentationFields, recordOf } from "@/lib/officialContract";
import crypto from "node:crypto";
import { moneyUnits, parseContractPlan, splitInstallments } from "@/lib/contractPaymentPlan";
import { saveContractInstallments } from "./financeCenter";
import { normalizeDailyVisitOptions, resolveDailyVisitItem } from "@/lib/dailyVisitItems";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  auditLogs,
  atelierExpenseSources,
  customers,
  employeeProjectAssignments,
  equipmentReservations,
  invoiceItems,
  invoices,
  expenses,
  payments,
  personnelSalaryRecords,
  rentalEquipment,
  studioEquipment,
  studioCalendarEvents,
  studioContractItems,
  studioContracts,
  studioInstallments,
  studioCustomers,
  studioDailyVisits,
  studioDailyVisitPersonnel,
  studioDailyVisitTitles,
  studioPersonnel,
  studioPlanningPersonnel,
  studioProjectTypes,
  studioProjects,
  studioReservations,
  systemSettings,
} from "@/db/schema";
import { ApiError, assertUuid, decimal } from "@/lib/apiError";
import { toLatinDigits } from "@/lib/dateUtils";
import { canAccessPermission, type EmployeeContext } from "@/services/access";
import { logAuditEvent } from "@/services/audit";
import { createInvoice } from "@/services/invoice";
import { postCanonicalExpense, postCanonicalReceipt } from "@/services/financial";
import type { Transaction } from "@/services/product";
import { getNextSequenceCode } from "@/services/sequence";
import { createStudioCustomer } from "@/services/studio/customerService";
import {
  createStudioProject,
  logProjectTimeline,
} from "@/services/studio/projectService";
import {
  assertEquipmentScheduleAvailable,
  assertPersonnelReservationAvailable,
  assertReservationResources,
  lockScheduleResources,
} from "@/services/studio/scheduling";
import { assertDailyVisitFinancialPermissions } from "@/services/studio/dailyVisitAuthorization";

export const CONTRACT_PENDING = "draft";
export const CONTRACT_APPROVED = "signed";

async function recognizePlanningObligation(
  tx: Transaction,
  actor: EmployeeContext,
  input: { sourceType: "personnel_wage" | "rental"; sourceId: string; projectId: string | null; title: string; category: string; amount: number; dueDate: Date | null },
) {
  const [link] = await tx.select().from(atelierExpenseSources).where(and(eq(atelierExpenseSources.sourceType, input.sourceType), eq(atelierExpenseSources.sourceId, input.sourceId))).limit(1);
  if (!link) return postCanonicalExpense(tx, {
    requestKey: `atelier-planning-obligation:${input.sourceType}:${input.sourceId}`,
    requestHash: requestHash({ sourceType: input.sourceType, sourceId: input.sourceId, projectId: input.projectId, amount: input.amount }),
    projectId: input.projectId, title: input.title, category: input.category, amount: input.amount,
    expenseDate: new Date(), dueDate: input.dueDate, paid: false, sourceType: input.sourceType, sourceId: input.sourceId,
  }, { userId: actor.employeeId, employeeId: actor.employeeId, userName: actor.employeeName });
  const [expense] = await tx.select().from(expenses).where(eq(expenses.id, link.expenseId)).for("update").limit(1);
  if (!expense) throw new ApiError(409, "سند هزینه مرتبط یافت نشد.");
  if (Number(expense.paidAmount) > 0 && Number(expense.amount) !== input.amount) throw new ApiError(409, "مبلغ تعهدی که پرداخت دارد قابل تغییر نیست.");
  const [updated] = await tx.update(expenses).set({ title: input.title, amount: input.amount.toFixed(2), dueDate: input.dueDate }).where(eq(expenses.id, expense.id)).returning();
  return { expense: updated, payment: null };
}

type ContractItemInput = {
  id?: string;
  title?: unknown;
  description?: unknown;
  quantity?: unknown;
  unitPrice?: unknown;
  notes?: unknown;
};
type ContractInput = {
  officialDetails?: unknown;
  idempotencyKey?: unknown;
  projectTypeId?: unknown;
  customerName?: unknown;
  mobile?: unknown;
  contractDate?: unknown;
  programDate?: unknown;
  programEndDate?: unknown;
  executionLocation?: unknown;
  typeMetadata?: unknown;
  notes?: unknown;
  termsAndConditions?: unknown;
  items?: unknown;
  paidAmount?: unknown;
  discountAmount?: unknown;
  paymentAccountId?: unknown;
  paymentMethod?: unknown;
  customerDetails?: unknown;
  expectedRevision?: unknown;
  customerRevision?: unknown;
  expectedCatalog?: unknown;
  proposedPaymentPlan?: unknown;
};

const customFieldTypes = ["text", "textarea", "number", "time", "date"] as const;
type CustomFieldType = typeof customFieldTypes[number];
type CustomField = { key: string; label: string; type: CustomFieldType; required: boolean };
export function normalizeProjectFields(value: unknown): CustomField[] {
  if (!Array.isArray(value) || value.length > 30) throw new ApiError(400, "حداکثر ۳۰ فیلد اختصاصی معتبر است.");
  const fields = value.map((field) => {
    if (!field || typeof field !== "object" || Array.isArray(field)) throw new ApiError(400, "ساختار فیلد اختصاصی معتبر نیست.");
    const key = String(field.key || "").trim();
    const label = cleanText(field.label, "عنوان فیلد", true, 80)!;
    const type = String(field.type || "text") as CustomFieldType;
    if (!/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(key) || key.startsWith("__") || key === "paymentDraft") throw new ApiError(400, "شناسه فیلد اختصاصی معتبر نیست.");
    if (!customFieldTypes.includes(type)) throw new ApiError(400, "نوع فیلد اختصاصی معتبر نیست.");
    if (field.required !== undefined && typeof field.required !== "boolean") throw new ApiError(400, "الزامی بودن فیلد معتبر نیست.");
    return { key, label, type, required: field.required === true };
  });
  if (new Set(fields.map(field => field.key)).size !== fields.length) throw new ApiError(400, "شناسه فیلدهای اختصاصی باید یکتا باشد.");
  return fields;
}
function validateProjectMetadata(metadata: Record<string, unknown>, fields: CustomField[], requireAll: boolean) {
  for (const field of fields) {
    const value = metadata[field.key];
    if (field.required && requireAll && (value === undefined || value === null || String(value).trim() === "")) throw new ApiError(400, `${field.label} الزامی است.`);
    if (value === undefined || value === null || String(value).trim() === "") continue;
    if (typeof value !== "string" || value.length > 2000) throw new ApiError(400, `${field.label} معتبر نیست.`);
    if (field.type === "number" && !Number.isFinite(Number(value))) throw new ApiError(400, `${field.label} باید عدد باشد.`);
    if (field.type === "time" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new ApiError(400, `${field.label} زمان معتبری نیست.`);
    if (field.type === "date" && Number.isNaN(new Date(value).getTime())) throw new ApiError(400, `${field.label} تاریخ معتبری نیست.`);
  }
}

const customerDetailTextFields = ["phone", "email", "storeName", "city", "region", "postalCode", "address", "groomName", "brideName", "socialMedia", "referrer", "specialPreferences", "customerNotes", "studioNotes"] as const;
type CustomerDetailTextField = typeof customerDetailTextFields[number];
type CustomerDetails = Partial<Record<CustomerDetailTextField, string | null>> & {
  latitude?: string | null; longitude?: string | null;
  contactPersonRole?: "groom" | "bride" | "father" | "mother" | "manager" | "self" | "other" | null;
  anniversaryDate?: Date | null;
  socialConsent?: boolean;
  vipLevel?: "standard" | "gold" | "platinum" | "vip";
  paymentTermsDays?: number | null;
  creditLimit?: string | null;
};
function parseCustomerDetails(value: unknown, config: unknown): CustomerDetails & Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ApiError(400, "اطلاعات مشتری معتبر نیست.");
  const source = value as Record<string, unknown>;
  const fields = contractCustomerFields(config).filter(field => field.visible);
  const raw = Object.fromEntries(fields.filter(field => Object.hasOwn(source, field.key)).map(field => [field.key, source[field.key]]));
  const details: CustomerDetails & Record<string, unknown> = {};
  for (const field of fields) {
    if (!isCustomCustomerField(field.key) || !Object.hasOwn(raw, field.key)) continue;
    try {
      details[field.key] = normalizeCustomCustomerValue(field, raw[field.key]);
    } catch (error) {
      throw new ApiError(422, (error as Error).message);
    }
  }
  for (const key of customerDetailTextFields) if (Object.hasOwn(raw, key)) details[key] = cleanText(raw[key], key, false, 2000);
  for (const key of ["latitude", "longitude"] as const) if (Object.hasOwn(raw, key)) {
    const text = cleanText(raw[key], key, false, 30);
    if (text && (!Number.isFinite(Number(text)) || Math.abs(Number(text)) > (key === "latitude" ? 90 : 180))) throw new ApiError(400, `${key} معتبر نیست.`);
    details[key] = text;
  }
  if (Object.hasOwn(raw, "contactPersonRole")) {
    const role = cleanText(raw.contactPersonRole, "نقش مخاطب", false, 20);
    if (role && !["groom", "bride", "father", "mother", "manager", "self", "other"].includes(role)) throw new ApiError(400, "نقش مخاطب معتبر نیست.");
    details.contactPersonRole = role as CustomerDetails["contactPersonRole"];
  }
  if (Object.hasOwn(raw, "anniversaryDate")) details.anniversaryDate = raw.anniversaryDate ? validDate(raw.anniversaryDate, "تاریخ مناسبت") : null;
  if (Object.hasOwn(raw, "socialConsent")) {
    if (typeof raw.socialConsent !== "boolean") throw new ApiError(400, "رضایت انتشار تصاویر معتبر نیست.");
    details.socialConsent = raw.socialConsent;
  }
  if (Object.hasOwn(raw, "vipLevel")) {
    if (!["standard", "gold", "platinum", "vip"].includes(String(raw.vipLevel))) throw new ApiError(400, "سطح مشتری معتبر نیست.");
    details.vipLevel = raw.vipLevel as CustomerDetails["vipLevel"];
  }
  if (Object.hasOwn(raw, "paymentTermsDays")) {
    const value = raw.paymentTermsDays;
    if (value === null || value === "") details.paymentTermsDays = null;
    else {
      const days = Number(value);
      if (!Number.isInteger(days) || days < 0 || days > 3650) throw new ApiError(400, "مهلت پرداخت معتبر نیست.");
      details.paymentTermsDays = days;
    }
  }
  if (Object.hasOwn(raw, "creditLimit")) details.creditLimit = raw.creditLimit === null || raw.creditLimit === "" ? null : decimal(raw.creditLimit, "سقف اعتبار", 2);
  return details;
}
async function applyCustomerDetails(tx: Transaction, baseId: string, studioId: string, details: CustomerDetails & Record<string, unknown>) {
  const base: Partial<typeof customers.$inferInsert> = { updatedAt: new Date() };
  const studio: Partial<typeof studioCustomers.$inferInsert> = { updatedAt: new Date() };
  for (const key of ["phone", "email", "storeName", "city", "region", "postalCode", "address", "customerNotes"] as const) {
    if (details[key] === undefined) continue;
    if (key === "customerNotes") base.notes = details[key];
    else base[key] = details[key];
  }
  for (const key of ["latitude", "longitude", "paymentTermsDays", "creditLimit"] as const) if (details[key] !== undefined) base[key] = details[key] as never;
  for (const key of ["groomName", "brideName", "contactPersonRole", "anniversaryDate", "socialMedia", "referrer", "socialConsent", "vipLevel"] as const) if (details[key] !== undefined) studio[key] = details[key] as never;
  if (details.specialPreferences !== undefined) studio.specialPreferences = details.specialPreferences;
  if (details.studioNotes !== undefined) studio.notes = details.studioNotes;
  const custom = Object.entries(details).filter(([key]) => isCustomCustomerField(key));
  if (custom.length) {
    const [existing] = await tx.select({ values: studioCustomers.contractFieldValues }).from(studioCustomers)
      .where(eq(studioCustomers.id, studioId)).for("update").limit(1);
    const values = { ...existing?.values };
    for (const [key, value] of custom) {
      if (value === null) delete values[key];
      else if (typeof value === "boolean" || typeof value === "string") values[key] = value;
    }
    studio.contractFieldValues = values;
  }
  if (Object.keys(base).length > 1) await tx.update(customers).set(base).where(eq(customers.id, baseId));
  if (Object.keys(studio).length > 1) await tx.update(studioCustomers).set(studio).where(eq(studioCustomers.id, studioId));
}

async function assertSharedCustomerEditScope(tx: Transaction, actor: EmployeeContext, studioId: string, financial: boolean) {
  if (actor.permissions.has("*")) return;
  const projects = await tx.select({ projectId: studioProjects.projectId })
    .from(studioProjects).where(eq(studioProjects.studioCustomerId, studioId));
  if (financial && !projects.length && !await canAccessPermission(actor, "studio.finance.manage")) {
    throw new ApiError(403, "ویرایش اطلاعات مالی پروندهٔ مشتری به دسترسی مالی نیاز دارد.");
  }
  const projectIds = [...new Set(projects.flatMap(project => project.projectId ? [project.projectId] : []))];
  const assignments = projectIds.length ? await tx.select({ projectId: employeeProjectAssignments.projectId, permissionSet: employeeProjectAssignments.permissionSet })
    .from(employeeProjectAssignments)
    .where(and(eq(employeeProjectAssignments.employeeId, actor.employeeId), eq(employeeProjectAssignments.status, "active"), inArray(employeeProjectAssignments.projectId, projectIds))) : [];
  const grants = new Map(assignments.map(row => [row.projectId, (row.permissionSet || {}) as Record<string, unknown>]));
  const permissions = financial ? ["studio.contract.manage", "studio.finance.manage"] : ["studio.contract.manage"];
  const allowed = (projectId: string | null) => permissions.every(permission => {
    if (!projectId) return actor.permissions.has(permission);
    const scoped = grants.get(projectId);
    return Boolean(scoped && scoped[permission] !== false && (scoped[permission] === true || actor.permissions.has(permission)));
  });
  if (!projects.every(project => allowed(project.projectId))) {
    throw new ApiError(403, "ویرایش اطلاعات مشترک این مشتری به دسترسی همهٔ پروژه‌های مرتبط نیاز دارد.", "PROJECT_SCOPE_FORBIDDEN");
  }
}

const cleanText = (
  value: unknown,
  label: string,
  required = false,
  max = 4000,
) => {
  const text = typeof value === "string" ? value.trim() : "";
  if (required && !text) throw new ApiError(400, `${label} الزامی است.`);
  if (text.length > max)
    throw new ApiError(400, `${label} بیش از حد طولانی است.`);
  return text || null;
};
const cleanPhone = (value: unknown) => {
  const phone = toLatinDigits(String(value || "")).replace(/[\s()+-]/g, "");
  const normalized = phone.startsWith("98") ? `0${phone.slice(2)}` : phone;
  if (!/^09\d{9}$/.test(normalized))
    throw new ApiError(400, "شماره تماس معتبر نیست؛ نمونه: 09121234567");
  return normalized;
};
const validDate = (value: unknown, label: string, fallback?: Date) => {
  const date = value ? new Date(String(value)) : fallback;
  if (!date || Number.isNaN(date.getTime()))
    throw new ApiError(400, `${label} معتبر نیست.`);
  return date;
};
const money = (value: unknown, label: string) =>
  Number(decimal(value ?? 0, label, 2));
const requestHash = (value: unknown) =>
  crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

function parseItems(
  value: unknown,
): Array<{
  title: string;
  description: string | null;
  quantity: number;
  unitPrice: number;
  notes: string | null;
  position: number;
}> {
  if (!Array.isArray(value) || !value.length)
    throw new ApiError(400, "حداقل یک آیتم قرارداد الزامی است.");
  if (value.length > 50)
    throw new ApiError(400, "حداکثر ۵۰ آیتم برای هر قرارداد مجاز است.");
  return value.map((raw: ContractItemInput, position) => {
    const title = cleanText(raw?.title, "عنوان آیتم", true, 160)!;
    const quantity = Number(raw?.quantity ?? 1);
    const unitPrice = money(raw?.unitPrice, "قیمت آیتم");
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 10000)
      throw new ApiError(400, "تعداد آیتم معتبر نیست.");
    return {
      title,
      description: cleanText(raw?.description, "توضیحات آیتم"),
      quantity,
      unitPrice,
      notes: cleanText(raw?.notes, "یادداشت آیتم"),
      position,
    };
  });
}

export async function listProjectTypes(includeInactive = false) {
  return db
    .select()
    .from(studioProjectTypes)
    .where(includeInactive ? undefined : eq(studioProjectTypes.active, true))
    .orderBy(asc(studioProjectTypes.sortOrder), asc(studioProjectTypes.title));
}

export async function listDailyVisitTitles(includeInactive = false) {
  return db.select().from(studioDailyVisitTitles).where(includeInactive ? undefined : eq(studioDailyVisitTitles.active, true)).orderBy(asc(studioDailyVisitTitles.sortOrder), asc(studioDailyVisitTitles.title));
}

export async function saveDailyVisitTitle(actor: EmployeeContext, value: Record<string, unknown>, id?: string) {
  const title = cleanText(value.title, "عنوان مراجعه", true, 120)!;
  return db.transaction(async (tx) => {
    const [existing] = id ? (assertUuid(id), await tx.select().from(studioDailyVisitTitles).where(eq(studioDailyVisitTitles.id, id)).for("update").limit(1)) : [];
    const mode = String(value.mode ?? existing?.mode ?? "simple");
    if (!["simple", "secondary_options"].includes(mode)) throw new ApiError(400, "نوع آیتم مراجعه نامعتبر است.");
    const secondaryOptions = normalizeDailyVisitOptions(value.secondaryOptions ?? existing?.secondaryOptions ?? []);
    if (mode === "secondary_options" && value.active !== false && !secondaryOptions.some(option => option.active)) throw new ApiError(400, "آیتم دومرحله‌ای باید حداقل یک گزینه فعال داشته باشد.");
    const sortOrder = Number(value.sortOrder ?? existing?.sortOrder ?? 0);
    if (!Number.isSafeInteger(sortOrder)) throw new ApiError(400, "ترتیب نمایش نامعتبر است.");
    const values = { title, active: value.active !== false, sortOrder, mode, defaultPrice: money(value.defaultPrice ?? existing?.defaultPrice ?? 0, "قیمت پیش‌فرض").toFixed(2), secondaryOptions, updatedAt: new Date() };
    const [row] = id ? (assertUuid(id), await tx.update(studioDailyVisitTitles).set(values).where(eq(studioDailyVisitTitles.id, id)).returning()) : await tx.insert(studioDailyVisitTitles).values(values).onConflictDoUpdate({ target: studioDailyVisitTitles.title, set: values }).returning();
    if (!row) throw new ApiError(404, "عنوان مراجعه یافت نشد.");
    await logAuditEvent(id ? "DAILY_VISIT_TITLE_UPDATED" : "DAILY_VISIT_TITLE_CREATED", "studio_daily_visit_title", row.id, { before: existing || null, after: values }, { userId: actor.employeeId, employeeId: actor.employeeId, userName: actor.employeeName }, tx);
    return row;
  });
}

export async function saveProjectType(
  actor: EmployeeContext,
  value: Record<string, unknown>,
  id?: string,
) {
  const title = cleanText(value.title, "عنوان نوع پروژه", true, 80)!;
  const code =
    String(value.code || title)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_|_$/g, "") || `type_${crypto.randomUUID().slice(0, 8)}`;
  const fieldSchema = value.fieldSchema === undefined ? undefined : normalizeProjectFields(value.fieldSchema);
  return db.transaction(async (tx) => {
    if (id && fieldSchema !== undefined) {
      assertUuid(id);
      const [previousType] = await tx.select({ fieldSchema: studioProjectTypes.fieldSchema })
        .from(studioProjectTypes).where(eq(studioProjectTypes.id, id)).for("update").limit(1);
      if (!previousType) throw new ApiError(404, "نوع پروژه یافت نشد.");
      const previousFields = normalizeProjectFields(previousType.fieldSchema);
      const previousLabels = Object.fromEntries(previousFields.map(field => [field.key, field.label]));
      await tx.update(studioContracts).set({
        typeMetadata: sql`coalesce(${studioContracts.typeMetadata}, '{}'::jsonb) || jsonb_build_object('__fieldDefinitions', ${JSON.stringify(previousFields)}::jsonb, '__fieldLabels', ${JSON.stringify(previousLabels)}::jsonb)`,
      }).where(and(eq(studioContracts.projectTypeId, id), sql`not (coalesce(${studioContracts.typeMetadata}, '{}'::jsonb) ? '__fieldDefinitions')`));
    }
    const row = id
      ? (assertUuid(id),
        (
          await tx
            .update(studioProjectTypes)
            .set({
              title,
              active: value.active !== false,
              sortOrder: Number(value.sortOrder || 0),
              ...(fieldSchema !== undefined ? { fieldSchema } : {}),
              updatedAt: new Date(),
            })
            .where(eq(studioProjectTypes.id, id))
            .returning()
        )[0])
      : (
          await tx
            .insert(studioProjectTypes)
            .values({
              code,
              title,
              active: value.active !== false,
              sortOrder: Number(value.sortOrder || 0),
              fieldSchema: fieldSchema || [],
            })
            .returning()
        )[0];
    if (!row) throw new ApiError(404, "نوع پروژه یافت نشد.");
    await logAuditEvent(
      id ? "ATELIER_PROJECT_TYPE_UPDATED" : "ATELIER_PROJECT_TYPE_CREATED",
      "studio_project_type",
      row.id,
      { title: row.title, active: row.active },
      {
        userId: actor.employeeId,
        employeeId: actor.employeeId,
        userName: actor.employeeName,
      },
      tx,
    );
    return row;
  });
}

export function calculateContractPricing(itemsInput: unknown, discountInput?: unknown) {
  const items = parseItems(itemsInput);
  const itemsTotal = items.reduce(
    (sum, item) => sum + item.quantity * item.unitPrice,
    0,
  );
  const discountAmount = money(discountInput, "مبلغ تخفیف");
  if (discountAmount > itemsTotal)
    throw new ApiError(400, "مبلغ تخفیف نمی‌تواند بیشتر از جمع آیتم‌ها باشد.");
  const total = itemsTotal - discountAmount;
  return { items, total, discountAmount };
}

export function previewContractTypeMetadata(fieldSchema: unknown, metadata: Record<string, unknown>) {
  const fields = normalizeProjectFields(fieldSchema);
  validateProjectMetadata(metadata, fields, true);
}

async function matchConfirmedCustomer(tx: Transaction, revision: unknown, name: string, mobile: string) {
  if (!revision || typeof revision !== "object" || !("studioId" in revision)) throw new ApiError(400, "مرجع مشتری معتبر نیست.");
  const studioId = revision.studioId;
  assertUuid(studioId);
  const [customer] = await tx.select({ id: customers.id, name: customers.name, mobile: customers.mobile }).from(studioCustomers)
    .innerJoin(customers, eq(studioCustomers.customerId, customers.id)).where(eq(studioCustomers.id, studioId)).for("share").limit(1);
  if (!customer || customer.name !== name || customer.mobile !== mobile) throw new ApiError(409, "پروندهٔ مشتری پس از پیش‌نمایش تغییر کرده است. پیش‌نمایش تازه بگیرید.");
  return { id: studioId, customerId: customer.id };
}

export async function createPendingContract(
  actor: EmployeeContext,
  value: ContractInput,
) {
  const atelierConfig = await getAtelierConfig();
  const configuredPrefix = String(
    (atelierConfig.contract as Record<string, unknown> | undefined)
      ?.numberPrefix || "CTR",
  )
    .trim()
    .replace(/[^A-Za-z0-9_\u0600-\u06ff-]/g, "")
    .slice(0, 16);
  const idempotencyKey =
    cleanText(value.idempotencyKey, "کلید درخواست", false, 200) ||
    crypto.randomUUID();
  const projectTypeId = String(value.projectTypeId || "");
  assertUuid(projectTypeId);
  const customerName = cleanText(value.customerName, "نام مشتری", true, 180)!;
  const mobile = cleanPhone(value.mobile);
  const contractDate = validDate(
    value.contractDate,
    "تاریخ ثبت قرارداد",
    new Date(),
  );
  const programDate = validDate(value.programDate, "تاریخ برنامه");
  const programEndDate = validDate(
    value.programEndDate,
    "زمان پایان برنامه",
    new Date(programDate.getTime() + 4 * 60 * 60 * 1000),
  );
  if (programEndDate <= programDate)
    throw new ApiError(400, "زمان پایان برنامه باید بعد از شروع باشد.");
  const { items, total, discountAmount } = calculateContractPricing(value.items, value.discountAmount);
  const proposedPaymentPlan = value.proposedPaymentPlan === undefined ? null : parseContractPlan(value.proposedPaymentPlan, total.toFixed(2));
  if (proposedPaymentPlan) splitInstallments(total.toFixed(2), proposedPaymentPlan.expectedDeposit, proposedPaymentPlan.dueDates);
  const paidAmount = money(value.paidAmount, "مبلغ پرداخت‌شده");
  if (paidAmount > total)
    throw new ApiError(
      400,
      "مبلغ پرداخت‌شده نمی‌تواند بیشتر از مبلغ قرارداد باشد.",
    );
  const paymentAccountId = value.paymentAccountId
    ? String(value.paymentAccountId)
    : null;
  if (paidAmount > 0 && !paymentAccountId)
    throw new ApiError(
      400,
      "برای مبلغ پرداخت‌شده، حساب دریافت را انتخاب کنید.",
    );
  if (paymentAccountId) assertUuid(paymentAccountId);

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`final-contract:${idempotencyKey}`}, 0))`,
    );
    const [prior] = await tx
      .select()
      .from(studioContracts)
      .where(eq(studioContracts.idempotencyKey, idempotencyKey))
      .limit(1);
    if (prior) return getContractById(prior.id, tx);
    const customerDetails = parseCustomerDetails(value.customerDetails, await lockedOfficialConfig(tx));
    const [type] = await tx
      .select()
      .from(studioProjectTypes)
      .where(
        and(
          eq(studioProjectTypes.id, projectTypeId),
          eq(studioProjectTypes.active, true),
        ),
      )
      .limit(1);
    if (!type) throw new ApiError(404, "نوع پروژه انتخاب‌شده یافت نشد.");
    const projectFields = normalizeProjectFields(type.fieldSchema);
    const providedMetadata = typeof value.typeMetadata === "object" && value.typeMetadata && !Array.isArray(value.typeMetadata)
      ? value.typeMetadata as Record<string, unknown> : {};
    validateProjectMetadata(providedMetadata, projectFields, true);
    if (paymentAccountId) {
      const [account] = await tx
        .select({ id: accounts.id })
        .from(accounts)
        .where(
          and(eq(accounts.id, paymentAccountId), eq(accounts.status, "active")),
        )
        .limit(1);
      if (!account) throw new ApiError(404, "حساب دریافت فعال یافت نشد.");
    }
    const customerType = type.code;
    if (value.expectedCatalog !== undefined) {
      const expectedRows = value.expectedCatalog;
      if (!Array.isArray(expectedRows) || expectedRows.length > 1010) throw new ApiError(400, "فهرست اقلام پیش‌نمایش معتبر نیست.");
      for (const expected of [...expectedRows].sort((a, b) => String(a?.id).localeCompare(String(b?.id)))) {
        assertUuid(expected?.id);
        const catalog = await tx.execute(sql`SELECT name,description,base_price,kind,specifications,updated_at FROM studio_catalog WHERE id=${expected.id}::uuid AND active FOR SHARE`);
        const row = catalog.rows[0];
        if (!row || row.name !== expected.name || row.description !== expected.description || Number(row.base_price) !== Number(expected.price)
          || (expected.kind !== undefined && row.kind !== expected.kind)
          || (expected.revision !== undefined && (row.updated_at instanceof Date ? row.updated_at : new Date(String(row.updated_at))).toISOString() !== expected.revision)
          || (expected.itemIds !== undefined && JSON.stringify((row.specifications as {itemIds?: unknown})?.itemIds ?? []) !== JSON.stringify(expected.itemIds))) {
          throw new ApiError(409, "خدمت یا قیمت پکیج پس از پیش‌نمایش تغییر کرده است. پیش‌نمایش تازه بگیرید.");
        }
      }
    }
    const customer = value.customerRevision !== undefined
      ? await matchConfirmedCustomer(tx, value.customerRevision, customerName, mobile)
      : await createStudioCustomer(
      { name: customerName, mobile, customerType },
      tx,
      true,
    );
    const [canonicalCustomer] = await tx.select({ name: customers.name })
      .from(customers).where(eq(customers.id, customer.customerId)).limit(1);
    if (!canonicalCustomer || canonicalCustomer.name.trim() !== customerName) {
      throw new ApiError(409, "این شماره همراه با نام دیگری در پروندهٔ مشتری ثبت شده است. پیش از ساخت قرارداد، نام پرونده را بررسی کنید.", "CUSTOMER_NAME_MISMATCH");
    }
    if (Object.keys(customerDetails).length) await assertSharedCustomerEditScope(tx, actor, customer.id, Object.hasOwn(customerDetails, "paymentTermsDays") || Object.hasOwn(customerDetails, "creditLimit"));
    await applyCustomerDetails(tx, customer.customerId, customer.id, customerDetails);
    const projectTitle =
      type.code === "wedding"
        ? `${type.title} ${cleanText((value.typeMetadata as Record<string, unknown>)?.groomName, "نام داماد") || customerName}`
        : `${type.title} ${customerName}`;
    const project = await createStudioProject(
      {
        studioCustomerId: customer.id,
        title: projectTitle,
        eventType: type.code,
        eventDate: programDate,
        mainLocation: cleanText(value.executionLocation, "محل اجرا"),
        status: "contract",
        totalContractValue: total,
        notes: cleanText(value.notes, "توضیحات"),
        actorId: actor.employeeId,
        authorName: actor.employeeName,
      },
      tx,
    );
    const sequenceNumber = await getNextSequenceCode("studio_contract", tx);
    const contractNumber = `${configuredPrefix || "CTR"}-${sequenceNumber.replace(/^CTR-/, "")}`;
    const [contract] = await tx
      .insert(studioContracts)
      .values({
        contractNumber,
        officialDetails: value.officialDetails === undefined ? null : checkedOfficialInput(value.officialDetails),
        studioProjectId: project.id,
        idempotencyKey,
        projectTypeId,
        typeMetadata: {
          ...providedMetadata,
          __officialIssuancePending: false,
          __paymentPlan: proposedPaymentPlan,
          __fieldLabels: Object.fromEntries(projectFields.map(field => [field.key, field.label])),
          __fieldDefinitions: projectFields,
          __customerEnteredKeys: Object.keys(customerDetails),
          paymentDraft:
            paidAmount > 0
              ? {
                  accountId: paymentAccountId,
                  method:
                    cleanText(value.paymentMethod, "روش پرداخت", false, 50) ||
                    "card_transfer",
                }
              : null,
        },
        totalAmount: total.toFixed(2),
        discountAmount: discountAmount.toFixed(2),
        depositAmount: paidAmount.toFixed(2),
        contractDate,
        deliveryCommitmentDate: programDate,
        programDate,
        programEndDate,
        executionLocation: cleanText(value.executionLocation, "محل اجرا"),
        notes: cleanText(value.notes, "توضیحات"),
        termsAndConditions: cleanText(
          value.termsAndConditions,
          "شرایط قرارداد",
        ),
        status: CONTRACT_PENDING,
        financialStatus: "draft",
      })
      .returning();
    await tx
      .insert(studioContractItems)
      .values(
        items.map((item) => ({
          ...item,
          quantity: item.quantity.toFixed(2),
          unitPrice: item.unitPrice.toFixed(2),
          contractId: contract.id,
        })),
      );
    await logProjectTimeline(
      project.id,
      {
        actionType: "CONTRACT_CREATED",
        title: `ثبت پیش‌قرارداد ${contractNumber}`,
        description: `قرارداد ${type.title} برای ${customerName} ثبت شد.`,
        authorName: actor.employeeName,
        actorEmployeeId: actor.employeeId,
        metadata: { contractId: contract.id, status: CONTRACT_PENDING, total },
      },
      tx,
    );
    await logAuditEvent(
      "ATELIER_CONTRACT_CREATED",
      "studio_contract",
      contract.id,
      {
        studioProjectId: project.id,
        status: CONTRACT_PENDING,
        total,
        items: items.length,
      },
      {
        userId: actor.employeeId,
        employeeId: actor.employeeId,
        userName: actor.employeeName,
      },
      tx,
    );
    return getContractById(contract.id, tx);
  });
}

export async function approveContract(
  actor: EmployeeContext,
  contractId: string,
  confirmation?: { expectedRevision: string; receipt?: { amount: string; accountId: string; method: string } },
) {
  assertUuid(contractId);
  return db.transaction(async (tx) => {
    const [contract] = await tx
      .select()
      .from(studioContracts)
      .where(eq(studioContracts.id, contractId))
      .for("update")
      .limit(1);
    if (!contract) throw new ApiError(404, "قرارداد یافت نشد.");
    if (confirmation && (contract.updatedAt.toISOString() !== confirmation.expectedRevision || Number(contract.depositAmount) !== 0 || contract.status !== CONTRACT_PENDING)) {
      throw new ApiError(409, "پیش‌قرارداد پس از پیش‌نمایش تغییر کرده است. پیش‌نمایش تازه بگیرید.");
    }
    if (contract.status === CONTRACT_APPROVED && contract.invoiceId)
      return getContractById(contractId, tx);
    if (contract.status !== CONTRACT_PENDING)
      throw new ApiError(409, "فقط پیش‌قرارداد قابل تأیید است.");
    const [project] = await tx
      .select({
        id: studioProjects.id,
        title: studioProjects.title,
        coreProjectId: studioProjects.projectId,
        customerId: customers.id,
        customerName: customers.name,
        customerMobile: customers.mobile,
        customerAddress: customers.address,
      })
      .from(studioProjects)
      .innerJoin(
        studioCustomers,
        eq(studioCustomers.id, studioProjects.studioCustomerId),
      )
      .innerJoin(customers, eq(customers.id, studioCustomers.customerId))
      .where(eq(studioProjects.id, contract.studioProjectId))
      .limit(1);
    if (!project?.coreProjectId)
      throw new ApiError(422, "اتصال مالی قرارداد کامل نیست.");
    const items = await tx
      .select()
      .from(studioContractItems)
      .where(eq(studioContractItems.contractId, contractId))
      .orderBy(asc(studioContractItems.position));
    if (!items.length)
      throw new ApiError(422, "قرارداد بدون آیتم قابل تأیید نیست.");
    const metadata = (contract.typeMetadata || {}) as Record<string, any>;
    const paymentDraft = metadata.paymentDraft as {
      accountId?: string;
      method?: string;
    } | null;
    if (Number(contract.depositAmount) > 0 && !paymentDraft?.accountId)
      throw new ApiError(422, "حساب دریافت بیعانه مشخص نشده است.");
    const plan = metadata.__paymentPlan ? parseContractPlan(metadata.__paymentPlan, contract.totalAmount) : null;
    const receipt = confirmation?.receipt;
    if (receipt) {
      if (!await canAccessPermission(actor, "studio.finance.create_receipt", project.coreProjectId)) throw new ApiError(403, "دسترسی ثبت دریافت وجود ندارد.");
      if (!plan || plan.expectedDeposit !== receipt.amount) throw new ApiError(409, "مبلغ ثبت دریافت با بیعانهٔ موردانتظار یکسان نیست.");
    }
    const postedDeposit = receipt?.amount ?? contract.depositAmount;
    const schedule = splitInstallments(contract.totalAmount, postedDeposit, plan?.dueDates ?? []);
    const config = await lockedOfficialConfig(tx);
    const customerFields = contractCustomerFields(config);
    const canEditCustomer = await canAccessPermission(actor, "studio.contract.edit", project.coreProjectId);
    if (canEditCustomer) {
      const current = await getContractById(contractId, tx);
      const values = recordOf(current.customerDetails);
      const canEditFinance = await canAccessPermission(actor, "studio.finance.manage", project.coreProjectId);
      for (const field of customerFields) {
        if (!field.required || !field.visible || (financialCustomerField(field.key) && !canEditFinance)) continue;
        if (values[field.key] === undefined || values[field.key] === null || String(values[field.key]).trim() === "") {
          throw new ApiError(422, `در «اطلاعات پرونده مشتری»، «${field.label}» را تکمیل و پیش‌قرارداد را ذخیره کنید.`);
        }
      }
    }
    let officialSerial: string | null = null;
    let officialSnapshot: ReturnType<typeof prepareOfficialContract> | null = null;
    try {
      const range = checkedOfficialRange(config);
      if (range) {
        await readOfficialTemplate(tx);
        const snapshot = prepareOfficialContract({
          details: contract.officialDetails, config, customerName: project.customerName, customerMobile: project.customerMobile,
          customerAddress: customerFields.find(field => field.key === "address")?.print ? project.customerAddress : null, contractDate: contract.contractDate, programDate: contract.programDate,
          venue: contract.executionLocation, amount: contract.totalAmount,
          paid: postedDeposit, plan, installments: schedule,
        });
        officialSerial = await reserveOfficialSerial(tx, contractId, range);
        officialSnapshot = snapshot;
      }
    } catch (error) {
      if (!(error instanceof ApiError) || !["OFFICIAL_RANGE_INVALID", "OFFICIAL_RANGE_EXHAUSTED",
        "OFFICIAL_TEMPLATE_UNAVAILABLE", "OFFICIAL_TEMPLATE_INVALID"].includes(error.code ?? "")) throw error;
    }
    const invoice = await createInvoice(
      {
        requestKey: `final-contract:${contract.id}`,
        requestHash: requestHash({
          contractId: contract.id,
          total: contract.totalAmount,
          discountAmount: contract.discountAmount,
          items: items.map((item) => [
            item.title,
            item.quantity,
            item.unitPrice,
          ]),
        }),
        customerId: project.customerId,
        projectId: project.coreProjectId,
        invoiceDate: contract.contractDate,
        dueDate: contract.programDate || contract.deliveryCommitmentDate,
        items: items.map((item) => ({
          productType: "custom",
          isCustom: true,
          productName: item.title,
          customNotes: item.description || item.notes || undefined,
          quantity: Number(item.quantity),
          unitPrice: Number(item.unitPrice),
          unitCost: 0,
        })),
        invoiceDiscount: Number(contract.discountAmount),
        initialPayment: receipt
          ? { amount: Number(receipt.amount), accountId: receipt.accountId, paymentMethod: receipt.method, paymentDate: new Date() }
          : Number(contract.depositAmount) > 0
            ? {
                amount: Number(contract.depositAmount),
                accountId: paymentDraft!.accountId!,
                paymentMethod: paymentDraft?.method || "card_transfer",
                paymentDate: contract.contractDate,
              }
            : undefined,
        notes:
          contract.termsAndConditions || `قرارداد ${contract.contractNumber}`,
        auditContext: {
          userId: actor.employeeId,
          employeeId: actor.employeeId,
          userName: actor.employeeName,
        },
      },
      tx,
    );
    const approvedAt = new Date();
    await tx
      .update(studioContracts)
      .set({
        invoiceId: invoice.id,
        depositAmount: postedDeposit,
        status: CONTRACT_APPROVED,
        officialSerial,
        officialSnapshot,
        typeMetadata: { ...metadata, __officialIssuancePending: !officialSerial },
        financialStatus: "posted",
        approvedAt,
        approvedById: actor.employeeId,
        updatedAt: approvedAt,
      })
      .where(eq(studioContracts.id, contractId));
    if (schedule.length) {
      if (moneyUnits(invoice.balanceDue, "ماندهٔ فاکتور") !==
          moneyUnits(contract.totalAmount, "جمع قرارداد") - moneyUnits(postedDeposit, "وجه دریافتی")) throw new ApiError(409, "ماندهٔ فاکتور با برنامهٔ اقساط یکسان نیست.");
      await saveContractInstallments(actor, contractId, schedule, tx);
    }
    await tx
      .update(studioProjects)
      .set({
        status: "booked",
        totalContractValue: contract.totalAmount,
        eventDate: contract.programDate || contract.deliveryCommitmentDate,
        updatedAt: approvedAt,
      })
      .where(eq(studioProjects.id, contract.studioProjectId));
    const [calendar] = await tx
      .select({ id: studioCalendarEvents.id })
      .from(studioCalendarEvents)
      .where(eq(studioCalendarEvents.contractId, contractId))
      .limit(1);
    const eventValues = {
      contractId,
      studioProjectId: contract.studioProjectId,
      ownerEmployeeId: actor.employeeId,
      title: project.title,
      eventType: "shooting",
      startTime: contract.programDate || contract.deliveryCommitmentDate,
      endTime:
        contract.programEndDate ||
        new Date(
          (contract.programDate || contract.deliveryCommitmentDate).getTime() +
            4 * 60 * 60 * 1000,
        ),
      location: contract.executionLocation,
      status: "confirmed",
      notes: contract.notes,
      updatedAt: approvedAt,
    };
    if (calendar)
      await tx
        .update(studioCalendarEvents)
        .set(eventValues)
        .where(eq(studioCalendarEvents.id, calendar.id));
    else await tx.insert(studioCalendarEvents).values(eventValues);
    await logProjectTimeline(
      contract.studioProjectId,
      {
        actionType: "CONTRACT_APPROVED",
        title: `تأیید قرارداد ${contract.contractNumber}`,
        description: "قرارداد تأیید و سند مالی رسمی صادر شد.",
        authorName: actor.employeeName,
        actorEmployeeId: actor.employeeId,
        metadata: { contractId, invoiceId: invoice.id },
      },
      tx,
    );
    await logAuditEvent(
      "ATELIER_CONTRACT_APPROVED",
      "studio_contract",
      contractId,
      {
        invoiceId: invoice.id,
        officialSerial,
        studioProjectId: contract.studioProjectId,
        total: contract.totalAmount,
        postedDeposit,
      },
      {
        userId: actor.employeeId,
        employeeId: actor.employeeId,
        userName: actor.employeeName,
      },
      tx,
    );
    return getContractById(contractId, tx);
  });
}

export async function issueApprovedOfficialContract(actor: EmployeeContext, contractId: string) {
  assertUuid(contractId);
  if (!await canAccessPermission(actor, "admin.settings")) throw new ApiError(403, "صدور شمارهٔ رسمی به دسترسی مدیر نیاز دارد.");
  return db.transaction(async tx => {
    const [contract] = await tx.select().from(studioContracts).where(eq(studioContracts.id, contractId)).for("update").limit(1);
    if (!contract) throw new ApiError(404, "قرارداد یافت نشد.");
    if (contract.status !== CONTRACT_APPROVED || !contract.invoiceId) {
      throw new ApiError(409, "صدور شمارهٔ رسمی به قرارداد تأییدشده نیاز دارد.");
    }
    if (contract.officialSerial && contract.officialSnapshot) return { serial: contract.officialSerial };
    const metadata = recordOf(contract.typeMetadata);
    if (contract.officialSerial || contract.officialSnapshot || metadata.__officialIssuancePending !== true) {
      throw new ApiError(409, "صدور شماره برای این قرارداد قدیمی یا دارای سابقهٔ رسمی نیاز به بررسی مدیر سامانه دارد.");
    }
    const config = await lockedOfficialConfig(tx);
    const range = checkedOfficialRange(config);
    if (!range) throw new ApiError(422, "بازهٔ شمارهٔ رسمی را در تنظیمات قرارداد ذخیره کنید.");
    await readOfficialTemplate(tx);
    const [customer] = await tx.select({ name: customers.name, mobile: customers.mobile, address: customers.address })
      .from(studioProjects)
      .innerJoin(studioCustomers, eq(studioCustomers.id, studioProjects.studioCustomerId))
      .innerJoin(customers, eq(customers.id, studioCustomers.customerId))
      .where(eq(studioProjects.id, contract.studioProjectId)).limit(1);
    if (!customer) throw new ApiError(409, "پروندهٔ مشتری قرارداد یافت نشد.");
    const installments = await tx.select({ amount: studioInstallments.amount, dueDate: studioInstallments.dueDate })
      .from(studioInstallments).where(eq(studioInstallments.contractId, contractId)).orderBy(asc(studioInstallments.position));
    const [invoice] = await tx.select({ paidAmount: invoices.paidAmount, status: invoices.status }).from(invoices)
      .where(eq(invoices.id, contract.invoiceId)).for("update").limit(1);
    if (!invoice || !["issued", "corrected"].includes(invoice.status)) {
      throw new ApiError(409, "فاکتور فعال قرارداد برای صدور سند یافت نشد.");
    }
    const initialReceipt = await readVerifiedInitialReceipt(tx, contract, invoice.paidAmount);
    const snapshot = prepareOfficialContract({
      details: contract.officialDetails, config, customerName: customer.name, customerMobile: customer.mobile,
      customerAddress: contractCustomerFields(config).find(field => field.key === "address")?.print ? customer.address : null, contractDate: contract.contractDate, programDate: contract.programDate,
      venue: contract.executionLocation,
      amount: contract.totalAmount, paid: initialReceipt,
      plan: metadata.__paymentPlan ? parseContractPlan(metadata.__paymentPlan, contract.totalAmount) : null,
      installments,
    });
    const serial = await reserveOfficialSerial(tx, contractId, range);
    await tx.update(studioContracts).set({
      officialSerial: serial, officialSnapshot: snapshot, updatedAt: new Date(),
      typeMetadata: { ...metadata, __officialIssuancePending: false },
    }).where(eq(studioContracts.id, contractId));
    await logAuditEvent("ATELIER_OFFICIAL_CONTRACT_ISSUED", "studio_contract", contractId, { serial },
      { userId: actor.employeeId, employeeId: actor.employeeId, userName: actor.employeeName }, tx);
    return { serial };
  });
}

export async function correctOfficialPresentation(actor: EmployeeContext, contractId: string, input: unknown) {
  assertUuid(contractId);
  if (!await canAccessPermission(actor, "admin.settings")) {
    throw new ApiError(403, "اصلاح نسخهٔ رسمی به دسترسی مدیر نیاز دارد.");
  }
  const body = recordOf(input);
  const note = cleanText(body.reason, "دلیل اصلاح نسخهٔ رسمی", true, 250) ?? "";
  if (typeof body.revision !== "string" || body.confirmed !== true) {
    throw new ApiError(422, "پیش‌نمایش اصلاح را بررسی و تأیید کنید.");
  }
  const candidates = recordOf(body.fields);
  return db.transaction(async tx => {
    const [contract] = await tx.select().from(studioContracts).where(eq(studioContracts.id, contractId)).for("update").limit(1);
    if (!contract?.officialSerial || !contract.officialSnapshot || contract.status !== CONTRACT_APPROVED) {
      throw new ApiError(409, "نسخهٔ رسمی صادرشده برای اصلاح در دسترس نیست.");
    }
    if (contract.updatedAt.toISOString() !== body.revision) {
      throw new ApiError(409, "قرارداد پس از باز شدن فرم تغییر کرده است. فهرست را به‌روزرسانی و دوباره بررسی کنید.");
    }
    const snapshot = { ...contract.officialSnapshot };
    const changed: string[] = [];
    for (const [key,label] of officialPresentationFields) {
      if (!Object.hasOwn(candidates,key)) continue;
      if (typeof candidates[key] !== "string") throw new ApiError(422, `مقدار «${label}» معتبر نیست.`);
      const next = cleanText(candidates[key], label, false, 4000) ?? "";
      if (next === (snapshot[key] ?? "")) continue;
      snapshot[key] = next;
      changed.push(key);
    }
    if (!changed.length) return { serial: contract.officialSerial };
    const revision = createOfficialRevision({
      serial: contract.officialSerial!,
      previousSnapshot: contract.officialSnapshot!,
      nextSnapshot: snapshot,
      changedFields: changed,
      reason: note,
      previousUpdatedAt: contract.updatedAt.toISOString(),
    });
    await tx.update(studioContracts).set({ officialSnapshot: snapshot, updatedAt: new Date() })
      .where(eq(studioContracts.id, contractId));
    await logAuditEvent("ATELIER_OFFICIAL_PRESENTATION_CORRECTED", "studio_contract", contractId,
      revision,
      { userId: actor.employeeId, employeeId: actor.employeeId, userName: actor.employeeName }, tx);
    return { serial: contract.officialSerial };
  });
}

async function assertOfficialContractReadAccess(tx: Transaction, actor: EmployeeContext, projectId: string | null) {
  if (!await canAccessPermission(actor, "studio.contract.view", projectId, tx) ||
      !await canAccessPermission(actor, "studio.finance.view", projectId, tx)) {
    throw new ApiError(403, "مشاهدهٔ سند رسمی به مجوز مشاهدهٔ قرارداد و اطلاعات مالی همان پروژه نیاز دارد.");
  }
}

export async function getOfficialContractForPrint(actor: EmployeeContext, contractId: string, revisionId?: string) {
  assertUuid(contractId);
  if (revisionId) assertUuid(revisionId);
  return db.transaction(async tx => {
    const [row] = await tx.select({ id: studioContracts.id, serial: studioContracts.officialSerial, snapshot: studioContracts.officialSnapshot, status: studioContracts.status, projectId: studioProjects.projectId })
      .from(studioContracts)
      .innerJoin(studioProjects, eq(studioProjects.id, studioContracts.studioProjectId))
      .where(eq(studioContracts.id, contractId))
      .limit(1);
    if (!row) throw new ApiError(404, "قرارداد یافت نشد.");
    await assertOfficialContractReadAccess(tx, actor, row.projectId);
    if (!isIssuedContractStatus(row.status)) {
      throw new ApiError(409, "نسخهٔ رسمی صادرشده برای چاپ در دسترس نیست.");
    }
    if (!revisionId) {
      if (!row.serial || !row.snapshot) throw new ApiError(409, "نسخهٔ رسمی صادرشده برای چاپ در دسترس نیست.");
      return { serial: row.serial, snapshot: row.snapshot, revisionId: null };
    }
    const [revision] = await tx.select({ details: auditLogs.details })
      .from(auditLogs)
      .where(and(
        eq(auditLogs.id, revisionId),
        eq(auditLogs.entityType, "studio_contract"),
        eq(auditLogs.entityId, contractId),
        eq(auditLogs.action, "ATELIER_OFFICIAL_PRESENTATION_CORRECTED"),
      ))
      .limit(1);
    const details = recordOf(revision?.details);
    const selected = recordOf(details.nextSnapshot);
    if (details.schema !== "atelier-official-revision-v1" || !Object.keys(selected).length) {
      throw new ApiError(404, "نسخهٔ رسمی انتخاب‌شده یافت نشد.");
    }
    const serial = typeof details.serial === "string" && details.serial ? details.serial : row.serial;
    if (!serial) throw new ApiError(409, "شمارهٔ نسخهٔ رسمی در تاریخچه موجود نیست.");
    return { serial, snapshot: selected, revisionId };
  });
}

export async function listOfficialContractRevisions(actor: EmployeeContext, contractId: string) {
  assertUuid(contractId);
  return db.transaction(async tx => {
    const [row] = await tx.select({ id: studioContracts.id, serial: studioContracts.officialSerial, snapshot: studioContracts.officialSnapshot, status: studioContracts.status, projectId: studioProjects.projectId })
      .from(studioContracts)
      .innerJoin(studioProjects, eq(studioProjects.id, studioContracts.studioProjectId))
      .where(eq(studioContracts.id, contractId))
      .limit(1);
    if (!row) throw new ApiError(404, "قرارداد یافت نشد.");
    await assertOfficialContractReadAccess(tx, actor, row.projectId);
    const revisions = await tx.select({
      id: auditLogs.id,
      createdAt: auditLogs.createdAt,
      actorEmployeeId: auditLogs.actorEmployeeId,
      userName: auditLogs.userName,
      details: auditLogs.details,
    }).from(auditLogs)
      .where(and(
        eq(auditLogs.entityType, "studio_contract"),
        eq(auditLogs.entityId, contractId),
        eq(auditLogs.action, "ATELIER_OFFICIAL_PRESENTATION_CORRECTED"),
      ))
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id));
    return {
      contractId: row.id,
      serial: row.serial,
      status: row.status,
      currentSnapshot: row.snapshot,
      revisions: revisions.map(revision => ({
        id: revision.id,
        createdAt: revision.createdAt,
        actorEmployeeId: revision.actorEmployeeId,
        userName: revision.userName,
        details: revision.details,
      })),
    };
  });
}

export async function listOfficialContractArchive(actor: EmployeeContext, contractId: string) {
  const history = await listOfficialContractRevisions(actor, contractId);
  const revisions = history.revisions
    .filter(revision => recordOf(revision.details).schema === "atelier-official-revision-v1")
    .map(revision => {
      const details = recordOf(revision.details);
      return {
        revisionId: revision.id,
        createdAt: revision.createdAt,
        serial: typeof details.serial === "string" && details.serial ? details.serial : history.serial,
        snapshot: recordOf(details.nextSnapshot),
        source: "audit" as const,
      };
    });
  return {
    contractId: history.contractId,
    serial: history.serial,
    status: history.status,
    current: { revisionId: null, snapshot: history.currentSnapshot, source: "current" as const },
    revisions,
  };
}

export async function changeOfficialContractSerial(actor: EmployeeContext, contractId: string, value: unknown, reason: unknown) {
  assertUuid(contractId);
  const note = cleanText(reason, "دلیل تغییر شماره", true, 250);
  if (!await canAccessPermission(actor, "admin.settings")) throw new ApiError(403, "تغییر شماره فقط برای مدیر سامانه مجاز است.");
  return db.transaction(async tx => {
    const [row] = await tx.select().from(studioContracts).where(eq(studioContracts.id, contractId)).for("update").limit(1);
    if (!row?.officialSerial || !row.officialSnapshot || row.status !== CONTRACT_APPROVED)
      throw new ApiError(409, "فقط قرارداد رسمیِ فعال و تأییدشده قابل شماره‌گذاری مجدد است.");
    if (normalizeSerial(value) === row.officialSerial) return { serial: row.officialSerial };
    const range = checkedOfficialRange(await lockedOfficialConfig(tx));
    if (!range) throw new ApiError(422, "بازهٔ شمارهٔ رسمی در تنظیمات تعریف نشده است.");
    if (!normalizeSerial(value)) throw new ApiError(422, "شماره باید دقیقاً چهار رقم باشد.");
    const serial = await reserveOfficialSerial(tx, contractId, range, value);
    await tx.update(studioContracts).set({ officialSerial: serial, updatedAt: new Date() }).where(eq(studioContracts.id, contractId));
    await logAuditEvent("ATELIER_OFFICIAL_SERIAL_CHANGED", "studio_contract", contractId,
      { previous: row.officialSerial, serial, reason: note },
      { userId: actor.employeeId, employeeId: actor.employeeId, userName: actor.employeeName }, tx);
    return { serial };
  });
}
export async function getContractById(
  contractId: string,
  client: typeof db | Transaction = db,
) {
  assertUuid(contractId);
  const [row] = await getContractRecords([contractId], client);
  if (!row) throw new ApiError(404, "قرارداد یافت نشد.");
  const [profile] = await client.select({ base: customers, studio: studioCustomers })
    .from(studioCustomers).innerJoin(customers, eq(customers.id, studioCustomers.customerId))
    .where(eq(studioCustomers.id, row.customer.studioCustomerId)).limit(1);
  const c = profile?.base, s = profile?.studio;
  return { ...row, customerDetails: {
    ...s?.contractFieldValues,
    ...(c && s ? {
    phone: c.phone, email: c.email, storeName: c.storeName, city: c.city,
    region: c.region, postalCode: c.postalCode, address: c.address,
    latitude: c.latitude, longitude: c.longitude,
    groomName: s.groomName, brideName: s.brideName, contactPersonRole: s.contactPersonRole,
    anniversaryDate: s.anniversaryDate, socialMedia: s.socialMedia, referrer: s.referrer,
    socialConsent: s.socialConsent, vipLevel: s.vipLevel,
    specialPreferences: s.specialPreferences,
    customerNotes: c.notes, studioNotes: s.notes,
    paymentTermsDays: c.paymentTermsDays, creditLimit: c.creditLimit,
    } : {}),
  } };
}

async function getContractRecords(ids: string[], client: typeof db | Transaction = db) {
  if (!ids.length) return [];
  const rows = await client
    .select({
      contract: studioContracts,
      project: studioProjects,
      studioCustomerId: studioCustomers.id,
      customerId: customers.id,
      customerName: customers.name,
      mobile: customers.mobile,
      projectTypeTitle: studioProjectTypes.title,
      projectTypeCode: studioProjectTypes.code,
      invoicePaid: invoices.paidAmount,
      invoiceBalance: invoices.balanceDue,
    })
    .from(studioContracts)
    .innerJoin(
      studioProjects,
      eq(studioProjects.id, studioContracts.studioProjectId),
    )
    .innerJoin(
      studioCustomers,
      eq(studioCustomers.id, studioProjects.studioCustomerId),
    )
    .innerJoin(customers, eq(customers.id, studioCustomers.customerId))
    .leftJoin(
      studioProjectTypes,
      eq(studioProjectTypes.id, studioContracts.projectTypeId),
    )
    .leftJoin(invoices, eq(invoices.id, studioContracts.invoiceId))
    .where(inArray(studioContracts.id, ids));
  const allItems = await client
    .select()
    .from(studioContractItems)
    .where(inArray(studioContractItems.contractId, ids))
    .orderBy(asc(studioContractItems.position));
  const byContract = new Map<string, typeof allItems>();
  for (const item of allItems) byContract.set(item.contractId, [...(byContract.get(item.contractId) || []), item]);
  return rows.map((row) => {
  const items = byContract.get(row.contract.id) || [];
  return {
    ...row.contract,
    project: row.project,
    customer: {
      id: row.customerId,
      studioCustomerId: row.studioCustomerId,
      name: row.customerName,
      mobile: row.mobile,
    },
    projectType: {
      id: row.contract.projectTypeId,
      code: row.projectTypeCode || row.project.eventType,
      title: row.projectTypeTitle || row.project.eventType,
    },
    items,
    itemsTotal: items.reduce((sum, item) => sum + Number(item.quantity) * Number(item.unitPrice), 0),
    paidAmount: Number(row.invoicePaid ?? row.contract.depositAmount),
    remainingAmount: Number(
      row.invoiceBalance ??
        Math.max(
          0,
          Number(row.contract.totalAmount) - Number(row.contract.depositAmount),
        ),
    ),
  };
  });
}

export type ContractListSort = "date_desc" | "date_asc" | "amount_desc";

export type ContractListFilters = {
  search?: string;
  programFrom?: Date;
  programTo?: Date;
  sort?: ContractListSort;
  financeSortProjectIds?: string[] | null;
  limit?: number;
  offset?: number;
};

export async function listContracts(
  status?: "pending" | "approved" | "active" | "directory",
  allowedCoreProjectIds: string[] | null = null,
  reporting = false,
  filters: ContractListFilters = {},
) {
  const statusCondition =
    status === "pending"
      ? eq(studioContracts.status, CONTRACT_PENDING)
      : status === "approved"
        ? eq(studioContracts.status, CONTRACT_APPROVED)
        : status === "active"
          ? inArray(studioContracts.status, [CONTRACT_APPROVED, "in_progress", "completed"])
          : status === "directory"
            ? inArray(studioContracts.status, [CONTRACT_PENDING, CONTRACT_APPROVED, "in_progress", "completed"])
            : reporting ? undefined : inArray(studioContracts.status, [
              CONTRACT_PENDING,
              CONTRACT_APPROVED,
            ]);
  const scopeCondition =
    allowedCoreProjectIds === null
      ? undefined
      : allowedCoreProjectIds.length
        ? inArray(studioProjects.projectId, allowedCoreProjectIds)
        : sql`false`;
  const conditions = [statusCondition, scopeCondition];
  if (filters.programFrom) conditions.push(gte(studioContracts.programDate, filters.programFrom));
  if (filters.programTo) conditions.push(lt(studioContracts.programDate, filters.programTo));
  if (filters.search?.trim()) {
    const normalize = (value: string) => toLatinDigits(value).replace(/[يى]/g, "ی").replace(/ك/g, "ک");
    const term = normalize(filters.search.trim());
    const source = "يىك۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩";
    const target = "ییک01234567890123456789";
    conditions.push(or(...[studioContracts.contractNumber, studioProjects.title, customers.name, customers.mobile, studioProjectTypes.title]
      .map(column => sql`strpos(lower(translate(${column}, ${source}, ${target})), lower(${term})) > 0`))!);
  }
  const dateSort = sql`${studioContracts.programDate} DESC NULLS LAST`;
  const financeProjectIds = filters.financeSortProjectIds;
  const amount = financeProjectIds === null ? studioContracts.totalAmount
    : financeProjectIds?.length
      ? sql`CASE WHEN ${inArray(studioProjects.projectId, financeProjectIds)} THEN ${studioContracts.totalAmount} END`
      : sql`NULL::numeric`;
  const sort = filters.sort === "amount_desc" ? [sql`${amount} DESC NULLS LAST`, dateSort]
    : filters.sort === "date_asc" ? [asc(studioContracts.programDate)]
    : filters.sort === "date_desc" ? [dateSort]
    : [status === "approved" ? asc(studioContracts.programDate) : desc(studioContracts.createdAt)];
  const match = (client: typeof db | Transaction) => client
    .select({
      id: studioContracts.id,
      status: studioContracts.status,
      createdAt: studioContracts.createdAt,
      programDate: studioContracts.programDate,
    })
    .from(studioContracts)
    .innerJoin(studioProjects, eq(studioProjects.id, studioContracts.studioProjectId))
    .innerJoin(studioCustomers, eq(studioCustomers.id, studioProjects.studioCustomerId))
    .innerJoin(customers, eq(customers.id, studioCustomers.customerId))
    .leftJoin(studioProjectTypes, eq(studioProjectTypes.id, studioContracts.projectTypeId))
    .where(and(...conditions));
  const paged = filters.limit !== undefined;
  const pageSize = paged ? Math.max(1, Math.min(filters.limit || 100, 200)) : 1000000;
  const offset = paged ? Math.max(0, filters.offset || 0) : 0;
  const read = async (client: typeof db | Transaction) => {
    const query = match(client).orderBy(...sort, asc(studioContracts.id));
    const page = paged ? await query.limit(pageSize).offset(offset) : (await query).slice(0, pageSize);
    const total = paged
      ? (await client.select({ total: count() }).from(match(client).as("matching_contracts")))[0].total
      : page.length;
    const records = await getContractRecords(page.map((row) => row.id), client);
    const byId = new Map(records.map((row) => [row.id, row]));
    const contracts = page.flatMap((row) => byId.has(row.id) ? [byId.get(row.id)!] : []);
    if (status === "approved" && !filters.sort) {
      const now = Date.now();
      contracts.sort((a, b) => {
        const aTime = a.programDate ? +new Date(a.programDate) : Number.MAX_SAFE_INTEGER;
        const bTime = b.programDate ? +new Date(b.programDate) : Number.MAX_SAFE_INTEGER;
        const aFuture = aTime >= now;
        const bFuture = bTime >= now;
        if (aFuture !== bFuture) return aFuture ? -1 : 1;
        return aFuture ? aTime - bTime : bTime - aTime;
      });
    }
    return Object.assign(contracts, { hasMore: paged && offset + page.length < total, pageSize, offset, total });
  };
  return paged
    ? db.transaction(read, { isolationLevel: "repeatable read", accessMode: "read only" })
    : read(db);
}

export async function updateContract(
  actor: EmployeeContext,
  contractId: string,
  value: ContractInput,
) {
  assertUuid(contractId);
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(studioContracts)
      .where(eq(studioContracts.id, contractId))
      .for("update")
      .limit(1);
    if (!current) throw new ApiError(404, "قرارداد یافت نشد.");
    if (value.expectedRevision !== undefined && value.expectedRevision !== current.updatedAt.toISOString()) throw new ApiError(409, "قرارداد پس از تهیه پیشنهاد تغییر کرده است.", "AI_RECORD_REVISION_CHANGED");
    const approved =
      current.status === CONTRACT_APPROVED || Boolean(current.invoiceId);
    if (approved && (value.items !== undefined || value.discountAmount !== undefined))
      throw new ApiError(
        409,
        "آیتم مالی قرارداد تأییدشده از این مسیر قابل تغییر نیست.",
      );
    const patch: Partial<typeof studioContracts.$inferInsert> = {
      updatedAt: new Date(),
    };
    const parsedDetails = value.customerDetails === undefined ? {} :
      parseCustomerDetails(value.customerDetails, await lockedOfficialConfig(tx));
    if (value.customerName !== undefined || value.mobile !== undefined || value.customerDetails !== undefined) {
      const [identity] = await tx
        .select({ customerId: customers.id, studioCustomerId: studioCustomers.id })
        .from(studioProjects)
        .innerJoin(studioCustomers, eq(studioCustomers.id, studioProjects.studioCustomerId))
        .innerJoin(customers, eq(customers.id, studioCustomers.customerId))
        .where(eq(studioProjects.id, current.studioProjectId))
        .limit(1);
      if (!identity) throw new ApiError(422, "اتصال مشتری قرارداد کامل نیست.");
      await assertSharedCustomerEditScope(tx, actor, identity.studioCustomerId, Object.hasOwn(parsedDetails, "paymentTermsDays") || Object.hasOwn(parsedDetails, "creditLimit"));
      const customerPatch: Partial<typeof customers.$inferInsert> = { updatedAt: new Date() };
      if (value.customerName !== undefined) customerPatch.name = cleanText(value.customerName, "نام مشتری", true, 180)!;
      if (value.mobile !== undefined) {
        const mobile = cleanPhone(value.mobile);
        const [duplicate] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.mobile, mobile), ne(customers.id, identity.customerId))).limit(1);
        if (duplicate) throw new ApiError(409, "این شماره تماس متعلق به مشتری دیگری است.", "CUSTOMER_MOBILE_EXISTS");
        customerPatch.mobile = mobile;
      }
      if (Object.keys(customerPatch).length > 1) await tx.update(customers).set(customerPatch).where(eq(customers.id, identity.customerId));
      if (value.customerDetails !== undefined) await applyCustomerDetails(tx, identity.customerId, identity.studioCustomerId, parsedDetails);
    }
    if (value.officialDetails !== undefined) {
      if (current.status !== CONTRACT_PENDING) throw new ApiError(409, "اطلاعات نسخهٔ صادرشده از این مسیر تغییر نمی‌کند.");
      patch.officialDetails = checkedOfficialInput(value.officialDetails);
    }
    if (value.programDate !== undefined)
      patch.programDate = validDate(value.programDate, "تاریخ برنامه");
    if (value.programEndDate !== undefined)
      patch.programEndDate = validDate(value.programEndDate, "زمان پایان");
    if (value.executionLocation !== undefined)
      patch.executionLocation = cleanText(value.executionLocation, "محل اجرا");
    if (value.notes !== undefined)
      patch.notes = cleanText(value.notes, "توضیحات");
    if (value.termsAndConditions !== undefined)
      patch.termsAndConditions = cleanText(
        value.termsAndConditions,
        "شرایط قرارداد",
      );
    if (value.typeMetadata !== undefined || value.customerDetails !== undefined) {
      const nextMetadata =
        typeof value.typeMetadata === "object" &&
        value.typeMetadata &&
        !Array.isArray(value.typeMetadata)
          ? (value.typeMetadata as Record<string, unknown>)
          : {};
      const { paymentDraft: _ignoredPaymentDraft, __paymentPlan: _ignoredPaymentPlan, __customerEnteredKeys: _ignoredCustomerKeys, __fieldDefinitions: _ignoredFieldDefinitions, __fieldLabels: _ignoredFieldLabels, __officialIssuancePending: _ignoredOfficialIssuancePending, ...editableMetadata } = nextMetadata;
      const [projectType] = current.projectTypeId ? await tx.select({ fieldSchema: studioProjectTypes.fieldSchema }).from(studioProjectTypes).where(eq(studioProjectTypes.id, current.projectTypeId)).limit(1) : [];
      const currentMetadata = (current.typeMetadata || {}) as Record<string, unknown>;
      const activeFields = projectType ? normalizeProjectFields(projectType.fieldSchema) : [];
      const historicalFields = Array.isArray(currentMetadata.__fieldDefinitions) ? normalizeProjectFields(currentMetadata.__fieldDefinitions) : [];
      const fieldValidators = [...historicalFields, ...activeFields.filter(field => !historicalFields.some(historical => historical.key === field.key))];
      for (const field of fieldValidators) if (Object.hasOwn(editableMetadata, field.key) && editableMetadata[field.key] !== currentMetadata[field.key])
        validateProjectMetadata({ [field.key]: editableMetadata[field.key] }, [field], false);
      const previousEnteredKeys = Array.isArray((current.typeMetadata as Record<string, unknown> | null)?.__customerEnteredKeys)
        ? (current.typeMetadata as Record<string, unknown>).__customerEnteredKeys as string[] : [];
      patch.typeMetadata = {
        ...((current.typeMetadata || {}) as Record<string, unknown>),
        ...editableMetadata,
        __fieldDefinitions: historicalFields.length ? historicalFields : activeFields,
        __fieldLabels: currentMetadata.__fieldLabels || Object.fromEntries((historicalFields.length ? historicalFields : activeFields).map(field => [field.key, field.label])),
        __customerEnteredKeys: [...new Set([...previousEnteredKeys, ...Object.keys(parsedDetails)])],
      };
    }
    if (!approved && value.items !== undefined) {
      const items = parseItems(value.items),
        itemsTotal = items.reduce(
          (sum, item) => sum + item.quantity * item.unitPrice,
          0,
        );
      const discountAmount = value.discountAmount === undefined ? Number(current.discountAmount) : money(value.discountAmount, "مبلغ تخفیف");
      if (discountAmount > itemsTotal) throw new ApiError(400, "مبلغ تخفیف نمی‌تواند بیشتر از جمع آیتم‌ها باشد.");
      const total = itemsTotal - discountAmount;
      const paid =
        value.paidAmount === undefined
          ? Number(current.depositAmount)
          : money(value.paidAmount, "مبلغ پرداخت‌شده");
      if (paid > total)
        throw new ApiError(400, "مبلغ پرداخت‌شده بیشتر از مبلغ قرارداد است.");
      patch.totalAmount = total.toFixed(2);
      patch.discountAmount = discountAmount.toFixed(2);
      patch.depositAmount = paid.toFixed(2);
      await tx
        .delete(studioContractItems)
        .where(eq(studioContractItems.contractId, contractId));
      await tx
        .insert(studioContractItems)
        .values(
          items.map((item) => ({
            ...item,
            quantity: item.quantity.toFixed(2),
            unitPrice: item.unitPrice.toFixed(2),
            contractId,
          })),
        );
      await tx
        .update(studioProjects)
        .set({ totalContractValue: total.toFixed(2), updatedAt: new Date() })
        .where(eq(studioProjects.id, current.studioProjectId));
    }
    if (isIssuedContractStatus(current.status) && (
      patch.programDate !== undefined || patch.programEndDate !== undefined ||
      patch.executionLocation !== undefined || patch.notes !== undefined
    )) {
      const start = current.programDate ?? current.deliveryCommitmentDate;
      const defaultEnd = new Date(start.getTime() + 4 * 60 * 60 * 1000);
      const end = current.programEndDate ?? defaultEnd;
      const nextStart = patch.programDate ?? start;
      const nextEnd = patch.programEndDate ?? new Date(nextStart.getTime() + (end.getTime() - start.getTime()));
      if (nextEnd <= nextStart) throw new ApiError(422, "زمان پایان باید پس از زمان شروع برنامه باشد.");
      const moved = nextStart.getTime() !== start.getTime() || nextEnd.getTime() !== end.getTime();
      const eventScope = and(eq(studioCalendarEvents.contractId, contractId),
        eq(studioCalendarEvents.studioProjectId, current.studioProjectId),
        eq(studioCalendarEvents.eventType, "shooting"), ne(studioCalendarEvents.status, "cancelled"));
      if (moved) {
        const events = await tx.select({ personnel: studioCalendarEvents.assignedPersonnelIds })
          .from(studioCalendarEvents).where(eventScope).for("update");
        const items = await tx.select({ id: studioContractItems.id }).from(studioContractItems)
          .where(eq(studioContractItems.contractId, contractId)).for("update");
        const itemIds = items.map(item => item.id);
        const [dependencies] = itemIds.length ? await tx.select({
          present: sql<boolean>`EXISTS (SELECT 1 FROM ${studioPlanningPersonnel} WHERE ${inArray(studioPlanningPersonnel.contractItemId, itemIds)})
            OR EXISTS (SELECT 1 FROM ${equipmentReservations} WHERE ${inArray(equipmentReservations.contractItemId, itemIds)})
            OR EXISTS (SELECT 1 FROM ${rentalEquipment} WHERE ${inArray(rentalEquipment.contractItemId, itemIds)})`,
        }).from(studioContracts).where(eq(studioContracts.id, contractId)) : [];
        if (dependencies?.present || events.some(event => Array.isArray(event.personnel) && event.personnel.length)) {
          throw new ApiError(409, "پیش از تغییر زمان، وابستگی‌های برنامه‌ریزی پرسنل، تجهیزات یا اجاره را بررسی کنید.");
        }
        if (current.programEndDate && patch.programEndDate === undefined && patch.programDate) patch.programEndDate = nextEnd;
      }
      await tx.update(studioCalendarEvents).set({
        ...(moved ? { startTime: nextStart, endTime: nextEnd } : {}),
        location: patch.executionLocation, notes: patch.notes, updatedAt: new Date(),
      }).where(eventScope);
      if (patch.programDate !== undefined || patch.executionLocation !== undefined) {
        await tx.update(studioProjects).set({
          eventDate: patch.programDate ?? undefined, mainLocation: patch.executionLocation, updatedAt: new Date(),
        }).where(eq(studioProjects.id, current.studioProjectId));
      }
    }
    await tx.update(studioContracts).set(patch).where(eq(studioContracts.id, contractId));
    await logAuditEvent(
      "ATELIER_CONTRACT_UPDATED",
      "studio_contract",
      contractId,
      { before: current, fields: Object.keys(patch) },
      {
        userId: actor.employeeId,
        employeeId: actor.employeeId,
        userName: actor.employeeName,
      },
      tx,
    );
    return getContractById(contractId, tx);
  });
}

type SimpleMoneyInput = {
  customerRevision?: unknown;
  expectedVisitPrice?: unknown;
  itemId?: unknown;
  optionKey?: unknown;
  title?: unknown;
  date?: unknown;
  price?: unknown;
  paidAmount?: unknown;
  customerName?: unknown;
  mobile?: unknown;
  notes?: unknown;
  accountId?: unknown;
  paymentMethod?: unknown;
  idempotencyKey?: unknown;
  personnelAssignments?: unknown;
};
function simpleValues(value: SimpleMoneyInput, dateKey: string) {
  const price = money(value.price, "قیمت"),
    paidAmount = money(value.paidAmount, "مبلغ پرداخت‌شده");
  if (paidAmount > price)
    throw new ApiError(400, "مبلغ پرداخت‌شده نمی‌تواند بیشتر از قیمت باشد.");
  return {
    title: cleanText(value.title, "عنوان", true, 180)!,
    [dateKey]: validDate(value.date, "تاریخ"),
    price: price.toFixed(2),
    paidAmount: paidAmount.toFixed(2),
    customerName: cleanText(value.customerName, "اسم مشتری", true, 180)!,
    mobile: cleanPhone(value.mobile),
    notes: cleanText(value.notes, "توضیحات"),
  };
}
export async function listDailyVisits(
  filters: { search?: string; from?: Date; to?: Date; payment?: string; createdFrom?: Date; createdTo?: Date; projectId?: string; allowedCoreProjectIds?: string[] | null; limit?: number; offset?: number } = {},
) {
  const conditions = [];
  if (filters.createdFrom) conditions.push(gte(studioDailyVisits.createdAt, filters.createdFrom));
  if (filters.createdTo) conditions.push(lte(studioDailyVisits.createdAt, filters.createdTo));
  if (filters.projectId) conditions.push(eq(invoices.projectId, filters.projectId));
  if (filters.allowedCoreProjectIds != null) conditions.push(or(sql`${invoices.projectId} IS NULL`, filters.allowedCoreProjectIds.length ? inArray(invoices.projectId, filters.allowedCoreProjectIds) : sql`false`)!);
  if (filters.search)
    conditions.push(
      or(
        ilike(studioDailyVisits.title, `%${filters.search}%`),
        ilike(studioDailyVisits.customerName, `%${filters.search}%`),
        ilike(studioDailyVisits.mobile, `%${filters.search}%`),
      )!,
    );
  if (filters.from)
    conditions.push(gte(studioDailyVisits.visitDate, filters.from));
  if (filters.to) conditions.push(lte(studioDailyVisits.visitDate, filters.to));
  if (filters.payment === "paid")
    conditions.push(eq(studioDailyVisits.price, studioDailyVisits.paidAmount));
  if (filters.payment === "due")
    conditions.push(gt(studioDailyVisits.price, studioDailyVisits.paidAmount));
  const query = db
    .select({ record: studioDailyVisits, coreProjectId: invoices.projectId, invoicePaid: invoices.paidAmount, invoiceBalance: invoices.balanceDue })
    .from(studioDailyVisits)
    .leftJoin(invoices, eq(invoices.id, studioDailyVisits.invoiceId))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(filters.createdFrom ? desc(studioDailyVisits.createdAt) : desc(studioDailyVisits.visitDate));
  const rows = filters.limit === undefined
    ? await query
    : await query.limit(Math.max(1, filters.limit)).offset(Math.max(0, filters.offset ?? 0));
  const visitIds = rows.map(({ record }) => record.id);
  const invoiceIds = rows.map(({ record }) => record.invoiceId).filter((id): id is string => Boolean(id));
  const assignments = visitIds.length ? await db.select().from(studioDailyVisitPersonnel).where(and(inArray(studioDailyVisitPersonnel.dailyVisitId, visitIds), eq(studioDailyVisitPersonnel.status, "active"))).orderBy(asc(studioDailyVisitPersonnel.createdAt)) : [];
  const paymentHistory = invoiceIds.length ? await db.select({ payment: payments, accountName: accounts.name }).from(payments).innerJoin(accounts, eq(accounts.id, payments.accountId)).where(and(inArray(payments.invoiceId, invoiceIds), eq(payments.status, "completed"))).orderBy(asc(payments.paymentDate)) : [];
  return rows.map(({ record: row, coreProjectId, invoicePaid, invoiceBalance }) => ({
    ...row,
    coreProjectId,
    paidAmount: Number(invoicePaid ?? row.paidAmount),
    remainingAmount: Number(invoiceBalance ?? (Number(row.price) - Number(row.paidAmount))),
    personnelAssignments: assignments.filter((assignment) => assignment.dailyVisitId === row.id),
    personnelCost: assignments.filter((assignment) => assignment.dailyVisitId === row.id).reduce((sum, assignment) => sum + Number(assignment.wageSnapshot), 0),
    preliminaryProfit: Number(row.price) - assignments.filter((assignment) => assignment.dailyVisitId === row.id).reduce((sum, assignment) => sum + Number(assignment.wageSnapshot), 0),
    paymentHistory: paymentHistory.filter(({ payment }) => payment.invoiceId === row.invoiceId).map(({ payment, accountName }) => ({ ...payment, accountName, amount: Number(payment.amount) })),
  }));
}

async function syncDailyVisitPersonnel(tx: Transaction, actor: EmployeeContext, visit: typeof studioDailyVisits.$inferSelect, raw: unknown) {
  if (raw === undefined) {
    const active = await tx.select().from(studioDailyVisitPersonnel).where(and(eq(studioDailyVisitPersonnel.dailyVisitId, visit.id), eq(studioDailyVisitPersonnel.status, "active"))).orderBy(asc(studioDailyVisitPersonnel.createdAt));
    const personnelCost = active.reduce((sum, row) => sum + Number(row.wageSnapshot), 0);
    return { personnelAssignments: active, personnelCost, preliminaryProfit: Number(visit.price) - personnelCost };
  }
  if (!Array.isArray(raw)) throw new ApiError(400, "فهرست پرسنل مراجعه معتبر نیست.");
  if (raw.length > 20) throw new ApiError(400, "حداکثر ۲۰ تخصیص پرسنل مجاز است.");
  const parsed = raw.map((value) => {
    const row = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
    const personnelId = String(row.personnelId || ""); assertUuid(personnelId);
    return { id: row.id ? String(row.id) : null, personnelId, workTitle: cleanText(row.workTitle, "عنوان کار", true, 120)!, wage: money(row.wageAmount, "دستمزد") };
  });
  if (new Set(parsed.map((row) => `${row.personnelId}:${row.workTitle}`)).size !== parsed.length) throw new ApiError(400, "تخصیص تکراری پرسنل مجاز نیست.");
  const existing = await tx.select().from(studioDailyVisitPersonnel).where(and(eq(studioDailyVisitPersonnel.dailyVisitId, visit.id), eq(studioDailyVisitPersonnel.status, "active"))).for("update");
  const retained = new Set(parsed.map((row) => row.id).filter(Boolean));
  for (const old of existing.filter((row) => !retained.has(row.id))) {
    if (old.salaryRecordId) {
      const [link] = await tx.select().from(atelierExpenseSources).where(and(eq(atelierExpenseSources.sourceType, "personnel_wage"), eq(atelierExpenseSources.sourceId, old.salaryRecordId))).limit(1);
      if (link) {
        const [expense] = await tx.select().from(expenses).where(eq(expenses.id, link.expenseId)).for("update").limit(1);
        if (expense && Number(expense.paidAmount) > 0) throw new ApiError(409, "تخصیص دارای پرداخت مالی است و برای حذف به اصلاح مالی نیاز دارد.");
        if (expense) await tx.update(expenses).set({ status: "reversed", paymentStatus: "reversed", reversalReason: "حذف تخصیص پرسنل مراجعه روزانه", reversedAt: new Date() }).where(eq(expenses.id, expense.id));
      }
      await tx.update(personnelSalaryRecords).set({ financialStatus: "voided", voidReason: "حذف از مراجعه روزانه", voidedAt: new Date(), updatedAt: new Date() }).where(eq(personnelSalaryRecords.id, old.salaryRecordId));
    }
    await tx.update(studioDailyVisitPersonnel).set({ status: "removed", removedAt: new Date(), updatedAt: new Date() }).where(eq(studioDailyVisitPersonnel.id, old.id));
  }
  for (const assignment of parsed) {
    const [person] = await tx.select().from(studioPersonnel).where(and(eq(studioPersonnel.id, assignment.personnelId), eq(studioPersonnel.status, "active"))).limit(1);
    if (!person) throw new ApiError(404, "پرسنل فعال انتخاب‌شده یافت نشد.");
    const old = assignment.id ? existing.find((row) => row.id === assignment.id) : undefined;
    if (assignment.id && !old) throw new ApiError(404, "تخصیص مراجعه یافت نشد.");
    let salaryRecordId = old?.salaryRecordId || null;
    if (!salaryRecordId) {
      const [salary] = await tx.insert(personnelSalaryRecords).values({ personnelId: assignment.personnelId, salaryType: "per_project", rateAmount: assignment.wage.toFixed(2), unitsCount: "1", totalCalculated: assignment.wage.toFixed(2), paymentStatus: "pending", financialStatus: "draft", notes: `مراجعه روزانه: ${visit.title}` }).returning();
      salaryRecordId = salary.id;
    } else {
      const [link] = await tx.select().from(atelierExpenseSources).where(and(eq(atelierExpenseSources.sourceType, "personnel_wage"), eq(atelierExpenseSources.sourceId, salaryRecordId))).limit(1);
      if (link) {
        const [expense] = await tx.select().from(expenses).where(eq(expenses.id, link.expenseId)).for("update").limit(1);
        if (expense && Number(expense.paidAmount) > 0 && Number(expense.amount) !== assignment.wage) throw new ApiError(409, "دستمزد دارای پرداخت قابل تغییر نیست.");
      }
      await tx.update(personnelSalaryRecords).set({ personnelId: assignment.personnelId, rateAmount: assignment.wage.toFixed(2), totalCalculated: assignment.wage.toFixed(2), updatedAt: new Date() }).where(eq(personnelSalaryRecords.id, salaryRecordId));
    }
    await recognizePlanningObligation(tx, actor, { sourceType: "personnel_wage", sourceId: salaryRecordId, projectId: null, title: `دستمزد ${person.fullName} برای مراجعه ${visit.title}`, category: "salary", amount: assignment.wage, dueDate: visit.visitDate });
    const values = { personnelId: assignment.personnelId, personnelNameSnapshot: person.fullName, workTitle: assignment.workTitle, wageSnapshot: assignment.wage.toFixed(2), salaryRecordId, status: "active", removedAt: null, updatedAt: new Date() };
    if (old) await tx.update(studioDailyVisitPersonnel).set(values).where(eq(studioDailyVisitPersonnel.id, old.id));
    else await tx.insert(studioDailyVisitPersonnel).values({ dailyVisitId: visit.id, ...values }).onConflictDoUpdate({ target: [studioDailyVisitPersonnel.dailyVisitId, studioDailyVisitPersonnel.personnelId, studioDailyVisitPersonnel.workTitle], set: values });
  }
  const active = await tx.select().from(studioDailyVisitPersonnel).where(and(eq(studioDailyVisitPersonnel.dailyVisitId, visit.id), eq(studioDailyVisitPersonnel.status, "active"))).orderBy(asc(studioDailyVisitPersonnel.createdAt));
  const personnelCost = active.reduce((sum, row) => sum + Number(row.wageSnapshot), 0);
  return { personnelAssignments: active, personnelCost, preliminaryProfit: Number(visit.price) - personnelCost };
}

async function ensureSimpleCustomer(tx: Transaction, name: string, mobile: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`atelier-simple-customer:${mobile}`}, 0))`);
  const [existing] = await tx.select().from(customers).where(eq(customers.mobile, mobile)).limit(1);
  if (existing) return existing;
  const [created] = await tx.insert(customers).values({ code: `AT-SIMPLE-${crypto.randomUUID()}`, name, mobile, notes: "طرف حساب مالی مراجعه/رزرو؛ مشتری رسمی قرارداد نیست" }).returning();
  return created;
}

async function createSimpleInvoice(tx: Transaction, actor: EmployeeContext, kind: "daily_visit" | "reservation", sourceKey: string, values: ReturnType<typeof simpleValues>, accountId?: string | null, paymentMethod?: string | null) {
  const customer = await ensureSimpleCustomer(tx, values.customerName, values.mobile);
  const paid = Number(values.paidAmount);
  if (paid > 0 && !accountId) throw new ApiError(400, "برای ثبت دریافت، حساب مقصد الزامی است.");
  const documentDate = new Date(String(values.visitDate || values.reservedAt));
  if (Number.isNaN(documentDate.getTime())) throw new ApiError(400, "تاریخ سند نامعتبر است.");
  const invoice = await createInvoice({
    requestKey: `atelier-${kind}:${sourceKey}`,
    requestHash: requestHash({ kind, sourceKey, title: values.title, price: values.price, customerId: customer.id }),
    customerId: customer.id,
    invoiceDate: documentDate,
    dueDate: documentDate,
    items: [{ productType: "custom", isCustom: true, productName: values.title, quantity: 1, unitPrice: Number(values.price), unitCost: 0 }],
    initialPayment: paid > 0 ? { amount: paid, accountId: accountId!, paymentMethod: paymentMethod || "card_transfer", paymentDate: documentDate } : undefined,
    notes: kind === "daily_visit" ? "مراجعه روزانه آتلیه" : "رزرو آتلیه",
    auditContext: { userId: actor.employeeId, employeeId: actor.employeeId, userName: actor.employeeName },
  }, tx);
  return { customer, invoice };
}

async function updateSimpleInvoice(tx: Transaction, invoiceId: string, values: ReturnType<typeof simpleValues>) {
  const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for("update").limit(1);
  if (!invoice || invoice.status !== "issued") throw new ApiError(409, "سند مالی این رکورد قابل ویرایش نیست.");
  const total = Number(values.price), paid = Number(invoice.paidAmount);
  if (total < paid) throw new ApiError(422, "قیمت جدید نمی‌تواند از مبلغ دریافت‌شده کمتر باشد.");
  const dueDate = new Date(String(values.visitDate || values.reservedAt));
  if (Number.isNaN(dueDate.getTime())) throw new ApiError(400, "تاریخ سند نامعتبر است.");
  await tx.update(invoices).set({ subtotal: total.toFixed(2), grandTotal: total.toFixed(2), grossProfitTotal: total.toFixed(2), balanceDue: (total - paid).toFixed(2), paymentStatus: total === paid ? "paid" : paid > 0 ? "partial" : "unpaid", dueDate, updatedAt: new Date() }).where(eq(invoices.id, invoice.id));
  await tx.update(invoiceItems).set({ productNameSnapshot: values.title, unitPrice: total.toFixed(2), lineTotal: total.toFixed(2), lineProfit: total.toFixed(2) }).where(eq(invoiceItems.invoiceId, invoice.id));
  return { paid, remaining: total - paid };
}
export async function saveDailyVisit(
  actor: EmployeeContext,
  value: SimpleMoneyInput,
  id?: string,
  client: typeof db | Transaction = db,
) {
  if (!await canAccessPermission(actor, "studio.daily_visits.manage")) throw new ApiError(403, "دسترسی مدیریت مراجعات روزانه وجود ندارد.", "PERMISSION_REQUIRED");
  await assertDailyVisitFinancialPermissions(actor, value as Record<string, unknown>, !id);
  const run = async (tx: Transaction) => {
    const key = id ? null : cleanText(value.idempotencyKey, "کلید درخواست", false, 160) || crypto.randomUUID();
    if (key) {
      if (client === db && key.startsWith("reservation-conversion:")) throw new ApiError(400, "کلید تبدیل رزرو مخصوص عملیات انتقال است.");
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`daily-visit:${key}`}, 0))`);
      const [prior] = await tx.select().from(studioDailyVisits).where(eq(studioDailyVisits.idempotencyKey, key)).limit(1);
      if (prior) {
        if (key.startsWith("reservation-conversion:")) throw new ApiError(409, "این رزرو سابقه مراجعه دارد و نیازمند بررسی است.");
        const personnel = await syncDailyVisitPersonnel(tx, actor, prior, undefined);
        return { ...prior, remainingAmount: Number(prior.price) - Number(prior.paidAmount), ...personnel };
      }
    }
    let existing: typeof studioDailyVisits.$inferSelect | undefined;
    if (id) {
      assertUuid(id);
      [existing] = await tx.select().from(studioDailyVisits).where(eq(studioDailyVisits.id, id)).for("update").limit(1);
      if (!existing || existing.status !== "active") throw new ApiError(404, "مراجعه روزانه یافت نشد.");
    }
    const itemId = value.itemId === undefined ? existing?.itemSnapshot?.itemId || null : value.itemId ? String(value.itemId) : null;
    const optionKey = value.optionKey === undefined ? existing?.itemSnapshot?.optionKey || null : value.optionKey ? String(value.optionKey) : null;
    const unchangedItem = existing?.itemSnapshot && itemId === existing.itemSnapshot.itemId && optionKey === existing.itemSnapshot.optionKey;
    let itemSnapshot = unchangedItem && existing ? existing.itemSnapshot : null;
    let normalized = { ...value };
    if (unchangedItem && existing) {
      // Historical snapshots survive renamed, removed and disabled configuration.
      normalized = { ...normalized, title: existing.title, price: value.price ?? existing.price };
    } else if (itemId) {
      assertUuid(itemId);
      const [item] = await tx.select().from(studioDailyVisitTitles).where(eq(studioDailyVisitTitles.id, itemId)).for("share").limit(1);
      if (!item) throw new ApiError(404, "آیتم مراجعه یافت نشد.");
      const resolved = resolveDailyVisitItem(item, optionKey, value.price);
      if (value.expectedVisitPrice !== undefined && (Number(value.expectedVisitPrice) !== Number(resolved.price) || value.title !== resolved.title)) {
        throw new ApiError(409, "عنوان یا قیمت آیتم مراجعه پس از پیش‌نمایش تغییر کرده است.");
      }
      normalized = { ...normalized, title: resolved.title, price: resolved.price };
      itemSnapshot = resolved.itemSnapshot;
    } else if (optionKey) throw new ApiError(400, "گزینه ثانویه بدون آیتم معتبر نیست.");
    const vals = { ...simpleValues(normalized, "visitDate"), itemSnapshot } as typeof studioDailyVisits.$inferInsert;
    let row;
    if (id) {
      if (!existing || existing.status !== "active") throw new ApiError(404, "مراجعه روزانه یافت نشد.");
      if (!existing.invoiceId) throw new ApiError(409, "اتصال مالی مراجعه کامل نیست.");
      const financial = await updateSimpleInvoice(tx, existing.invoiceId, vals as ReturnType<typeof simpleValues>);
      [row] = await tx
        .update(studioDailyVisits)
        .set({ ...vals, paidAmount: financial.paid.toFixed(2), updatedAt: new Date() })
        .where(eq(studioDailyVisits.id, id))
        .returning();
    } else {
      if (value.customerRevision !== undefined) await matchConfirmedCustomer(tx, value.customerRevision, vals.customerName, vals.mobile);
      const canonical = await createSimpleInvoice(tx, actor, "daily_visit", key!, vals as ReturnType<typeof simpleValues>, cleanText(value.accountId, "حساب", false, 80), cleanText(value.paymentMethod, "روش پرداخت", false, 50));
      [row] = await tx
        .insert(studioDailyVisits)
        .values({ ...vals, customerId: canonical.customer.id, invoiceId: canonical.invoice.id, idempotencyKey: key, financialStatus: "posted", status: "active", createdById: actor.employeeId })
        .returning();
    }
    if (!row) throw new ApiError(404, "مراجعه روزانه یافت نشد.");
    const personnel = await syncDailyVisitPersonnel(tx, actor, row, value.personnelAssignments);
    await logAuditEvent(
      id ? "DAILY_VISIT_UPDATED" : "DAILY_VISIT_CREATED",
      "studio_daily_visit",
      row.id,
      { title: row.title, price: row.price, paidAmount: row.paidAmount },
      {
        userId: actor.employeeId,
        employeeId: actor.employeeId,
        userName: actor.employeeName,
      },
      tx,
    );
    return {
      ...row,
      remainingAmount: Number(row.price) - Number(row.paidAmount),
      ...personnel,
    };
  };
  return client === db ? db.transaction(run) : run(client as Transaction);
}
export async function deleteDailyVisit(actor: EmployeeContext, id: string) {
  assertUuid(id);
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(studioDailyVisits).where(eq(studioDailyVisits.id, id)).for("update").limit(1);
    if (!current) throw new ApiError(404, "مراجعه روزانه یافت نشد.");
    if (Number(current.paidAmount) > 0) throw new ApiError(409, "مراجعه دارای دریافت مالی است و باید از فرآیند برگشت وجه ابطال شود.");
    await syncDailyVisitPersonnel(tx, actor, current, []);
    if (current.invoiceId) await tx.update(invoices).set({ status: "cancelled", reversalReason: "ابطال مراجعه روزانه", updatedAt: new Date() }).where(eq(invoices.id, current.invoiceId));
    const [row] = await tx.update(studioDailyVisits).set({ status: "cancelled", financialStatus: "voided", updatedAt: new Date() }).where(eq(studioDailyVisits.id, id)).returning();
    if (!row) throw new ApiError(404, "مراجعه روزانه یافت نشد.");
    await logAuditEvent(
      "DAILY_VISIT_DELETED",
      "studio_daily_visit",
      id,
      { title: row.title },
      {
        userId: actor.employeeId,
        employeeId: actor.employeeId,
        userName: actor.employeeName,
      },
      tx,
    );
    return row;
  });
}

export type ReservationListFilters = {
  search?: string;
  status?: string;
  from?: Date;
  to?: Date;
  scope?: "all" | "mine" | "shared";
  personnelId?: string;
  ownerEmployeeId?: string;
  limit?: number;
  offset?: number;
};

export async function listReservations(reporting = false, actor?: EmployeeContext, filters: ReservationListFilters = {}) {
  const { reservationScope } = await import("./reservationAccess");
  const conditions = [await reservationScope(actor)];
  if (filters.status && ["pending", "completed", "cancelled", "converted"].includes(filters.status)) {
    conditions.push(eq(studioReservations.status, filters.status));
  } else {
    conditions.push(ne(studioReservations.status, "converted"));
  }
  if (filters.from) conditions.push(gte(studioReservations.reservedAt, filters.from));
  if (filters.to) conditions.push(lt(studioReservations.reservedAt, filters.to));
  if (filters.search) {
    const term = filters.search.trim();
    if (term) conditions.push(or(
      ilike(studioReservations.title, `%${term}%`),
      ilike(studioReservations.customerName, `%${term}%`),
      sql`translate(${studioReservations.mobile}, '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789') ILIKE ${`%${toLatinDigits(term)}%`}`,
    )!);
  }
  if (filters.ownerEmployeeId) conditions.push(eq(studioReservations.ownerEmployeeId, filters.ownerEmployeeId));
  if (filters.scope === "mine" && actor) conditions.push(eq(studioReservations.ownerEmployeeId, actor.employeeId));
  if (filters.scope === "shared" && actor) conditions.push(ne(studioReservations.ownerEmployeeId, actor.employeeId));
  if (filters.personnelId) {
    conditions.push(or(
      eq(studioReservations.assignedPersonnelId, filters.personnelId),
      sql`${studioReservations.sharedPersonnelIds} @> ${JSON.stringify([filters.personnelId])}::jsonb`,
      sql`exists (select 1 from reservation_managers m where m.reservation_id=${studioReservations.id} and m.personnel_id=${filters.personnelId}::uuid)`,
    )!);
  }
  const pageSize = reporting ? 512 : Math.max(1, Math.min(filters.limit ?? 100, 200));
  const offset = reporting ? 0 : Math.max(0, filters.offset ?? 0);
  const where = and(...conditions);
  const read = async (client: typeof db | Transaction) => {
    const query = (cursorId?: string) => client.select().from(studioReservations)
      .where(and(where, cursorId
        ? sql`(${studioReservations.reservedAt}, ${studioReservations.id}) >
          (SELECT reserved_at, id FROM studio_reservations WHERE id = ${cursorId}::uuid)`
        : undefined))
      .orderBy(asc(studioReservations.reservedAt), asc(studioReservations.id));
    const withManagers = async (page: (typeof studioReservations.$inferSelect)[]) => {
      if (!page.length) return [];
      const { rows: assignments } = await client.execute<{ reservation_id: string; personnel_id: string }>(
        sql`SELECT reservation_id, personnel_id FROM reservation_managers WHERE reservation_id IN (${sql.join(page.map(row => sql`${row.id}::uuid`), sql`, `)})`,
      );
      const managers = new Map<string, string[]>();
      for (const assignment of assignments) {
        const ids = managers.get(assignment.reservation_id);
        if (ids) ids.push(assignment.personnel_id);
        else managers.set(assignment.reservation_id, [assignment.personnel_id]);
      }
      return page.map(row => ({ ...row, managerPersonnelIds: managers.get(row.id) ?? [] }));
    };
    if (reporting) {
      const result: Awaited<ReturnType<typeof withManagers>> = [];
      let cursorId: string | undefined;
      while (true) {
        const page = await query(cursorId).limit(pageSize);
        result.push(...await withManagers(page));
        if (page.length < pageSize) break;
        cursorId = page.at(-1)!.id;
      }
      return Object.assign(result, { hasMore: false, pageSize, offset, total: result.length });
    }

    const rows = await query().limit(pageSize + 1).offset(offset);
    const [count] = await client.select({ total: sql<number>`count(*)::int` })
      .from(studioReservations).where(where);
    const result = await withManagers(rows.slice(0, pageSize));
    return Object.assign(result, { hasMore: rows.length > pageSize, pageSize, offset, total: count.total });
  };
  return db.transaction(read, { isolationLevel: "repeatable read", accessMode: "read only" });
}
export async function assertReservationTimeSlot(date: Date, client: typeof db | Transaction = db, excludeId?: string, until?: Date | null, strict = true) {
  if (until && (until <= date || +until - +date > 86400000)) throw new ApiError(422, "پایان رزرو باید بعد از شروع و در بازهٔ حداکثر ۲۴ ساعت باشد.");
  const start = until ? lt(studioReservations.reservedAt, until) : lte(studioReservations.reservedAt, date);
  const overlap = or(gt(studioReservations.reservedUntil, date),
    strict || until ? and(sql`${studioReservations.reservedUntil} IS NULL`, gte(studioReservations.reservedAt, date)) : undefined);
  const [existing] = await client.select({ id: studioReservations.id }).from(studioReservations)
    .where(and(start, overlap, sql`${studioReservations.status} NOT IN ('cancelled', 'converted')`, excludeId ? ne(studioReservations.id, excludeId) : undefined)).limit(1);
  if (existing) throw new ApiError(409, "برای این تاریخ و ساعت رزرو فعال ثبت شده است. ساعت دیگری انتخاب کنید.", "AI_RESERVATION_TIME_CONFLICT");
}

export async function saveReservation(
  actor: EmployeeContext,
  value: SimpleMoneyInput & { strictTimeSlot?: boolean; durationMinutes?: unknown; scheduledPersonnelId?: unknown; scheduledEquipmentIds?: unknown; customerRevision?: unknown; expectedRevision?: unknown; status?: unknown; ownerEmployeeId?: unknown; assignedPersonnelId?: unknown; viewerEmployeeIds?: unknown; sharedPersonnelIds?: unknown; managerPersonnelIds?: unknown },
  id?: string,
) {
  if (id) await (await import("./reservationAccess")).assertReservationManage(actor, id);
  const ownership = await (await import("./reservationAccess")).reservationOwnership(actor, value, id);
  const vals = {
    title: cleanText(value.title, "عنوان", true, 180)!,
    reservedAt: validDate(value.date, "تاریخ رزرو"),
    ...ownership,
    customerName: cleanText(value.customerName, "اسم مشتری", true, 180)!,
    mobile: cleanPhone(value.mobile),
    notes: cleanText(value.notes, "توضیحات"),
  };
  const requestedDuration = value.durationMinutes == null ? null : Number(value.durationMinutes);
  if (requestedDuration !== null && (!Number.isInteger(requestedDuration) || requestedDuration < 1 || requestedDuration > 1440)) {
    throw new ApiError(422, "مدت رزرو باید بین ۱ تا ۱۴۴۰ دقیقه باشد.");
  }
  const requestedPersonnel = value.scheduledPersonnelId;
  if (requestedPersonnel !== undefined) assertUuid(requestedPersonnel);
  const requestedEquipment = value.scheduledEquipmentIds;
  if (requestedEquipment !== undefined && (!Array.isArray(requestedEquipment) || requestedEquipment.length > 10)) throw new ApiError(422, "فهرست تجهیزات معتبر نیست.");
  const newEquipment = Array.isArray(requestedEquipment) ? [...new Set(requestedEquipment.map(id => { assertUuid(id); return id; }))] : undefined;
  if ((requestedPersonnel !== undefined || newEquipment !== undefined) && !actor.permissions.has("*")) throw new ApiError(403, "تخصیص منابع رزرو فقط برای مدیر مجاز است.");
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('studio-reservation-schedule', 0))`);
    let row;
    let personnelId = typeof requestedPersonnel === "string" ? requestedPersonnel : null;
    let equipmentIds = newEquipment ?? [];
    const ensureResources = async () => {
      if (!personnelId && !equipmentIds.length) return;
      if (!reservedUntil) throw new ApiError(422, "برای تخصیص منابع، مدت رزرو را مشخص کنید.");
      if (personnelId) {
        const [person] = await tx.select({ id: studioPersonnel.id }).from(studioPersonnel)
          .where(and(eq(studioPersonnel.id, personnelId), eq(studioPersonnel.status, "active"))).limit(1);
        if (!person) throw new ApiError(422, "پرسنل فعال پیدا نشد.");
      }
      await lockScheduleResources(tx, equipmentIds, personnelId ? [personnelId] : []);
      await assertReservationResources(tx, personnelId, equipmentIds, vals.reservedAt, reservedUntil, id);
    };
    let reservedUntil = requestedDuration === null ? null : new Date(+vals.reservedAt + requestedDuration * 60000);
    const ensureSlot = async () => {
      await assertReservationTimeSlot(vals.reservedAt, tx, id, reservedUntil, value.strictTimeSlot === true);
    };
    if (id) {
      assertUuid(id);
      const [existing] = await tx.select().from(studioReservations).where(and(eq(studioReservations.id, id), await (await import("./reservationAccess")).reservationScope(actor))).for("update").limit(1);
      if (!existing || ["cancelled", "converted"].includes(existing.status)) throw new ApiError(404, "رزرو یافت نشد.");
      if (value.expectedRevision !== undefined && value.expectedRevision !== existing.updatedAt.toISOString()) throw new ApiError(409, "رزرو پس از تهیه پیشنهاد تغییر کرده است. پیش‌نمایش تازه بگیرید.", "AI_RECORD_REVISION_CHANGED");
      await (await import("./reservationAccess")).assertReservationManage(actor, id, tx);
      if (requestedDuration === null && existing.reservedUntil) reservedUntil = new Date(+vals.reservedAt + (+existing.reservedUntil - +existing.reservedAt));
      if (requestedPersonnel === undefined) personnelId = existing.assignedPersonnelId && existing.reservedUntil ? existing.assignedPersonnelId : null;
      if (newEquipment === undefined) equipmentIds = (await tx.select({ id: equipmentReservations.equipmentId }).from(equipmentReservations).where(eq(equipmentReservations.studioReservationId,id))).map(row => row.id);
      await ensureSlot();
      await ensureResources();
      [row] = await tx
        .update(studioReservations)
        .set({ ...vals, reservedUntil, ...(requestedPersonnel !== undefined ? { assignedPersonnelId: personnelId } : {}), updatedAt: new Date() })
        .where(eq(studioReservations.id, id))
        .returning();
    } else {
      const key = cleanText(value.idempotencyKey, "کلید درخواست", false, 160) || crypto.randomUUID();
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`reservation:${key}`}, 0))`);
      const [prior] = await tx.select().from(studioReservations).where(eq(studioReservations.idempotencyKey, key)).limit(1);
      if (prior) { await (await import("./reservationAccess")).assertReservationAccess(actor, prior.id); return { ...prior, remainingAmount: Number(prior.price) - Number(prior.paidAmount) }; }
      await ensureSlot();
      await ensureResources();
      const customer = value.customerRevision !== undefined ? await matchConfirmedCustomer(tx, value.customerRevision, vals.customerName, vals.mobile) : null;
      [row] = await tx
        .insert(studioReservations)
        .values({ ...vals, reservedUntil, assignedPersonnelId: personnelId, ...(customer ? { customerId: customer.customerId } : {}), price: "0", paidAmount: "0", idempotencyKey: key, financialStatus: "not_applicable", status: "pending", createdById: actor.employeeId })
        .returning();
    }
    if (!row) throw new ApiError(404, "رزرو یافت نشد.");
    if (newEquipment !== undefined) {
      await tx.delete(equipmentReservations).where(eq(equipmentReservations.studioReservationId,row.id));
      if (equipmentIds.length && reservedUntil) await tx.insert(equipmentReservations).values(equipmentIds.map(equipmentId => ({
        equipmentId, studioReservationId: row.id, reservedFrom: vals.reservedAt, reservedTo: reservedUntil!,
      })));
    } else if (equipmentIds.length && reservedUntil) await tx.update(equipmentReservations)
      .set({ reservedFrom: vals.reservedAt, reservedTo: reservedUntil, updatedAt: new Date() }).where(eq(equipmentReservations.studioReservationId,row.id));
    await (await import("./reservationAccess")).saveReservationManagers(tx, actor, row.id, value);
    await logAuditEvent(
      id ? "RESERVATION_UPDATED" : "RESERVATION_CREATED",
      "studio_reservation",
      row.id,
      { title: row.title, reservedAt: row.reservedAt },
      {
        userId: actor.employeeId,
        employeeId: actor.employeeId,
        userName: actor.employeeName,
      },
      tx,
    );
    return {
      ...row,
      remainingAmount: 0,
    };
  });
}
export async function completeReservation(actor: EmployeeContext, id: string) {
  return hardDeleteReservation(actor, id, "RESERVATION_COMPLETED_AND_DELETED");
}
async function hardDeleteReservation(actor: EmployeeContext, id: string, action: string) {
  await (await import("./reservationAccess")).assertReservationManage(actor, id);
  if (!actor.permissions.has("*")) {
    if (!actor.permissions.has("studio.reservations.delete") && !actor.permissions.has("studio.reservations.manage")) throw new ApiError(403, "حذف رزرو مجاز نیست.");
    const [owner] = await db.select().from(studioReservations).where(eq(studioReservations.id, id)).limit(1);
    if (!owner || owner.ownerEmployeeId !== actor.employeeId) throw new ApiError(403, "دسترسی حذف رزرو وجود ندارد.");
  }
  assertUuid(id);
  await (await import("./reservationAccess")).assertReservationAccess(actor, id);
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(studioReservations).where(and(eq(studioReservations.id, id), await (await import("./reservationAccess")).reservationScope(actor))).for("update").limit(1);
    if (!current || current.status === "converted") throw new ApiError(404, "رزرو یافت نشد.");
    await logAuditEvent(
      action,
      "studio_reservation",
      id,
      { before: current, permanentDelete: true, historicalInvoicePreserved: Boolean(current.invoiceId) },
      {
        userId: actor.employeeId,
        employeeId: actor.employeeId,
        userName: actor.employeeName,
      },
      tx,
    );
    const [row] = await tx.delete(studioReservations).where(eq(studioReservations.id, id)).returning();
    return row;
  });
}
export async function deleteReservation(actor: EmployeeContext, id: string) {
  return hardDeleteReservation(actor, id, "RESERVATION_CANCELLED_AND_DELETED");
}

export async function convertReservationToDailyVisit(actor: EmployeeContext, id: string, value: SimpleMoneyInput) {
  assertUuid(id);
  if (!await canAccessPermission(actor, "studio.reservations.edit")) throw new ApiError(403, "دسترسی ویرایش رزرو وجود ندارد.", "PERMISSION_REQUIRED");
  if (!await canAccessPermission(actor, "studio.daily_visits.manage")) throw new ApiError(403, "دسترسی مدیریت مراجعات روزانه وجود ندارد.", "PERMISSION_REQUIRED");
  const { reservationScope } = await import("./reservationAccess");
  if (!await canAccessPermission(actor, "studio.reservations.delete")) throw new ApiError(403, "حذف رزرو مجاز نیست.");
  await assertDailyVisitFinancialPermissions(actor, value as Record<string, unknown>, true);
  const key = `reservation-conversion:${id}`;
  return db.transaction(async (tx) => {
    const [reservation] = await tx.select().from(studioReservations)
      .where(and(eq(studioReservations.id, id), await reservationScope(actor))).for("update").limit(1);
    if (!reservation) {
      const [converted] = await tx.select().from(studioDailyVisits)
        .where(and(eq(studioDailyVisits.idempotencyKey, key),
          actor.permissions.has("*") ? undefined : and(
            eq(studioDailyVisits.createdById, actor.employeeId),
            sql`exists (select 1 from audit_logs a where a.entity_id=${id}::uuid and a.entity_type='studio_reservation'
              and a.action='RESERVATION_CONVERTED_TO_DAILY_VISIT' and a.actor_employee_id=${actor.employeeId}::uuid
              and a.details->>'dailyVisitId'=${studioDailyVisits.id}::text
              and a.details->'before'->>'ownerEmployeeId'=${actor.employeeId})`,
          ))).limit(1);
      if (converted) return { ...converted, remainingAmount: Number(converted.price) - Number(converted.paidAmount) };
      throw new ApiError(404, "رزرو یافت نشد.");
    }
    if (!actor.permissions.has("*")) {
      if (reservation.ownerEmployeeId !== actor.employeeId) throw new ApiError(403, "دسترسی حذف رزرو وجود ندارد.");
      await (await import("./reservationAccess")).assertReservationManage(actor, id, tx);
    }
    const [existingVisit] = await tx.select().from(studioDailyVisits)
      .where(eq(studioDailyVisits.idempotencyKey, key)).limit(1);
    if (reservation.status === "converted" && existingVisit && reservation.convertedVisitId === existingVisit.id) {
      return { ...existingVisit, remainingAmount: Number(existingVisit.price) - Number(existingVisit.paidAmount) };
    }
    if (existingVisit || reservation.status === "converted" || reservation.convertedVisitId) {
      throw new ApiError(409, "پیوند مراجعهٔ قبلی با رزرو نیاز به بررسی دارد.", "RESERVATION_CONVERSION_REQUIRES_RECONCILIATION");
    }
    const [existingInvoice] = await tx.select({ id: invoices.id }).from(invoices)
      .where(eq(invoices.requestKey, "atelier-daily_visit:" + key)).limit(1);
    if (existingInvoice) throw new ApiError(409, "برای این تبدیل قبلاً سند مالی ثبت شده است و نیاز به بررسی دارد.");
    const visit = await saveDailyVisit(actor, {
      ...value,
      title: value.title ?? reservation.title,
      date: value.date ?? reservation.reservedAt,
      customerName: value.customerName ?? reservation.customerName,
      mobile: value.mobile ?? reservation.mobile,
      notes: value.notes ?? reservation.notes,
      idempotencyKey: key,
    }, undefined, tx);
    // A stale or reassigned mobile must never move an existing link to another debtor.
    // The visit and its financial entries are still inside this transaction.
    if (reservation.customerId && visit.customerId !== reservation.customerId) {
      throw new ApiError(409, "شماره تماس با مشتری متصل به رزرو مطابقت ندارد. پرونده را بررسی کنید.", "RESERVATION_CUSTOMER_CHANGED");
    }
    await logAuditEvent(
      "RESERVATION_CONVERTED_TO_DAILY_VISIT",
      "studio_reservation",
      id,
      { before: reservation, dailyVisitId: visit.id, atomic: true },
      { userId: actor.employeeId, employeeId: actor.employeeId, userName: actor.employeeName },
      tx,
    );
    const convertedAt = new Date();
    await tx.update(studioReservations).set({
      status: "converted", convertedVisitId: visit.id, completedAt: convertedAt,
      completedById: actor.employeeId, updatedAt: convertedAt,
    }).where(eq(studioReservations.id, id));
    await tx.update(equipmentReservations).set({ status: "cancelled", updatedAt: convertedAt })
      .where(and(eq(equipmentReservations.studioReservationId, id), eq(equipmentReservations.status, "reserved")));
    return visit;
  });
}

async function approvedItem(tx: Transaction, itemId: string) {
  assertUuid(itemId);
  const [row] = await tx
    .select({
      item: studioContractItems,
      contract: studioContracts,
      project: studioProjects,
    })
    .from(studioContractItems)
    .innerJoin(
      studioContracts,
      eq(studioContracts.id, studioContractItems.contractId),
    )
    .innerJoin(
      studioProjects,
      eq(studioProjects.id, studioContracts.studioProjectId),
    )
    .where(eq(studioContractItems.id, itemId))
    .limit(1);
  if (!row) throw new ApiError(404, "آیتم قرارداد یافت نشد.");
  if (row.contract.status !== CONTRACT_APPROVED)
    throw new ApiError(409, "فقط قرارداد تأییدشده قابل برنامه‌ریزی است.");
  return row;
}

async function assertPlanningScope(actor: EmployeeContext, project: typeof studioProjects.$inferSelect) {
  if (actor.permissions.has("*")) return;
  if (!project.projectId || !(await canAccessPermission(actor, "studio.planning.manage", project.projectId))) {
    throw new ApiError(403, "دسترسی به برنامه‌ریزی این قرارداد مجاز نیست.", "PROJECT_SCOPE_FORBIDDEN");
  }
}
export async function getPlanning(
  allowedCoreProjectIds: string[] | null = null,
) {
  const contracts = await listContracts("approved", allowedCoreProjectIds);
  const itemIds = contracts.flatMap((contract) =>
    contract.items.map(
      (item: typeof studioContractItems.$inferSelect) => item.id,
    ),
  );
  const [people, equipment, rentals] = itemIds.length
    ? await Promise.all([
        db
          .select({
            assignment: studioPlanningPersonnel,
            personnelName: studioPersonnel.fullName,
          })
          .from(studioPlanningPersonnel)
          .innerJoin(
            studioPersonnel,
            eq(studioPersonnel.id, studioPlanningPersonnel.personnelId),
          )
          .where(inArray(studioPlanningPersonnel.contractItemId, itemIds)),
        db
          .select()
          .from(equipmentReservations)
          .where(inArray(equipmentReservations.contractItemId, itemIds)),
        db
          .select()
          .from(rentalEquipment)
          .where(inArray(rentalEquipment.contractItemId, itemIds)),
      ])
    : [[], [], []];
  const [personnelOptions, equipmentOptions] = await Promise.all([
    db
      .select()
      .from(studioPersonnel)
      .where(eq(studioPersonnel.status, "active"))
      .orderBy(asc(studioPersonnel.fullName)),
    db
      .select()
      .from(studioEquipment)
      .where(ne(studioEquipment.currentHealthStatus, "retired"))
      .orderBy(asc(studioEquipment.title)),
  ]);
  return {
    contracts: contracts.map((contract) => ({
      ...contract,
      items: contract.items.map(
        (item: typeof studioContractItems.$inferSelect) => ({
          ...item,
          personnelAssignments: people
            .filter((row) => row.assignment.contractItemId === item.id)
            .map((row) => ({
              ...row.assignment,
              personnelName: row.personnelName,
            })),
          equipmentAssignments: equipment.filter(
            (row) => row.contractItemId === item.id,
          ),
          rentalRequirements: rentals.filter(
            (row) => row.contractItemId === item.id,
          ),
        }),
      ),
    })),
    personnelOptions,
    equipmentOptions,
  };
}

export async function assignPersonnelToItem(
  actor: EmployeeContext,
  itemId: string,
  value: Record<string, unknown>,
) {
  const personnelId = String(value.personnelId || "");
  assertUuid(personnelId);
  const start = validDate(value.startsAt, "زمان شروع"),
    end = validDate(value.endsAt, "زمان پایان");
  if (end <= start)
    throw new ApiError(400, "زمان پایان باید بعد از شروع باشد.");
  return db.transaction(async (tx) => {
    await lockScheduleResources(tx, [], [personnelId]);
    await assertPersonnelReservationAvailable(tx, personnelId, start, end);
      const info = await approvedItem(tx, itemId);
      await assertPlanningScope(actor, info.project);
    const [person] = await tx
      .select()
      .from(studioPersonnel)
      .where(
        and(
          eq(studioPersonnel.id, personnelId),
          eq(studioPersonnel.status, "active"),
        ),
      )
      .limit(1);
    if (!person) throw new ApiError(404, "پرسنل فعال یافت نشد.");
    if (value.expectedNewAssignment === true && person.employeeId) throw new ApiError(409, "این تخصیص شامل دسترسی پروژه است. آن را از برنامه‌ریزی سامانه انجام دهید.");
    if (person.employeeId && info.project.projectId) {
      await tx.insert(employeeProjectAssignments).values({
        employeeId: person.employeeId,
        projectId: info.project.projectId,
        role: "atelier_personnel",
        status: "active",
        permissionSet: {},
      }).onConflictDoUpdate({
        target: [employeeProjectAssignments.employeeId, employeeProjectAssignments.projectId],
        set: { status: "active", endedAt: null },
      });
    }
    const conflict = await tx
      .select({ id: studioPlanningPersonnel.id })
      .from(studioPlanningPersonnel)
      .innerJoin(studioContractItems, eq(studioContractItems.id, studioPlanningPersonnel.contractItemId))
      .where(
        and(
          eq(studioPlanningPersonnel.personnelId, personnelId),
          eq(studioPlanningPersonnel.status, "active"),
          ne(studioContractItems.contractId, info.item.contractId),
          lt(studioPlanningPersonnel.startsAt, end),
          gt(studioPlanningPersonnel.endsAt, start),
        ),
      )
      .limit(1);
    if (conflict.length)
      throw new ApiError(
        409,
        `پرسنل «${person.fullName}» در این بازه برنامه دیگری دارد.`,
        "PERSONNEL_CONFLICT",
      );
    if (value.wageAmount === undefined || value.wageAmount === "")
      throw new ApiError(400, "دستمزد این کار باید به‌صورت دستی وارد شود.");
    const wage = money(value.wageAmount, "دستمزد");
    const [existing] = await tx
      .select()
      .from(studioPlanningPersonnel)
      .where(
        and(
          eq(studioPlanningPersonnel.contractItemId, itemId),
          eq(studioPlanningPersonnel.personnelId, personnelId),
        ),
      )
      .limit(1);
    if (value.expectedNewAssignment === true && existing) throw new ApiError(409, "این تخصیص بعد از پیش‌نمایش ثبت شده است.");
    let salaryRecordId = existing?.salaryRecordId || null;
    if (!salaryRecordId) {
      const [salary] = await tx
        .insert(personnelSalaryRecords)
        .values({
          personnelId,
          studioProjectId: info.project.id,
          salaryType: "per_project",
          rateAmount: wage.toFixed(2),
          unitsCount: "1",
          totalCalculated: wage.toFixed(2),
          paymentStatus: "pending",
          financialStatus: "draft",
          notes: `برنامه‌ریزی آیتم ${info.item.title}`,
        })
        .returning();
      salaryRecordId = salary.id;
    } else {
      const [salary] = await tx
        .select()
        .from(personnelSalaryRecords)
        .where(eq(personnelSalaryRecords.id, salaryRecordId))
        .limit(1);
      if (salary?.financialStatus === "posted")
        throw new ApiError(409, "دستمزد پرداخت‌شده قابل تغییر نیست.");
      await tx
        .update(personnelSalaryRecords)
        .set({
          rateAmount: wage.toFixed(2),
          totalCalculated: wage.toFixed(2),
          updatedAt: new Date(),
        })
        .where(eq(personnelSalaryRecords.id, salaryRecordId));
    }
    await recognizePlanningObligation(tx, actor, {
      sourceType: "personnel_wage", sourceId: salaryRecordId!, projectId: info.project.projectId,
      title: `دستمزد ${person.fullName} برای ${info.item.title}`, category: "salary", amount: wage, dueDate: end,
    });
    const values = {
      contractItemId: itemId,
      personnelId,
      startsAt: start,
      endsAt: end,
      wageSnapshot: wage.toFixed(2),
      salaryRecordId,
      notes: cleanText(value.notes, "توضیحات"),
      assignedById: actor.employeeId,
      updatedAt: new Date(),
    };
    const [row] = existing
      ? await tx
          .update(studioPlanningPersonnel)
          .set(values)
          .where(eq(studioPlanningPersonnel.id, existing.id))
          .returning()
      : await tx.insert(studioPlanningPersonnel).values(values).returning();
    await logProjectTimeline(
      info.project.id,
      {
        actionType: "PERSONNEL_ASSIGNED",
        title: `تخصیص ${person.fullName} به ${info.item.title}`,
        description: `دستمزد این تخصیص ${wage.toLocaleString("fa-IR")} تومان ثبت شد.`,
        authorName: actor.employeeName,
        actorEmployeeId: actor.employeeId,
        metadata: { contractItemId: itemId, personnelId, wageSnapshot: wage },
      },
      tx,
    );
    await logAuditEvent(
      "PLANNING_PERSONNEL_ASSIGNED",
      "studio_contract_item",
      itemId,
      { personnelId, wageSnapshot: wage, startsAt: start, endsAt: end },
      {
        userId: actor.employeeId,
        employeeId: actor.employeeId,
        userName: actor.employeeName,
      },
      tx,
    );
    return row;
  });
}

export async function updatePersonnelAssignment(actor: EmployeeContext, itemId: string, assignmentId: string, value: Record<string, unknown>) {
  assertUuid(assignmentId);
  const personnelId = String(value.personnelId || ""); assertUuid(personnelId);
  const start = validDate(value.startsAt, "زمان شروع"), end = validDate(value.endsAt, "زمان پایان");
  if (end <= start) throw new ApiError(400, "زمان پایان باید بعد از شروع باشد.");
  if (value.wageAmount === undefined || value.wageAmount === "") throw new ApiError(400, "دستمزد این کار باید وارد شود.");
  const wage = money(value.wageAmount, "دستمزد");
  return db.transaction(async (tx) => {
    const info = await approvedItem(tx, itemId); await assertPlanningScope(actor, info.project);
    const [current] = await tx.select().from(studioPlanningPersonnel).where(and(eq(studioPlanningPersonnel.id, assignmentId), eq(studioPlanningPersonnel.contractItemId, itemId))).for("update").limit(1);
    if (!current) throw new ApiError(404, "تخصیص پرسنل یافت نشد.");
    await lockScheduleResources(tx, [], [...new Set([current.personnelId, personnelId])]);
    const [person] = await tx.select().from(studioPersonnel).where(and(eq(studioPersonnel.id, personnelId), eq(studioPersonnel.status, "active"))).limit(1);
    if (!person) throw new ApiError(404, "پرسنل فعال یافت نشد.");
    const conflict = await tx.select({ id: studioPlanningPersonnel.id }).from(studioPlanningPersonnel).innerJoin(studioContractItems, eq(studioContractItems.id, studioPlanningPersonnel.contractItemId)).where(and(eq(studioPlanningPersonnel.personnelId, personnelId), eq(studioPlanningPersonnel.status, "active"), ne(studioPlanningPersonnel.id, assignmentId), ne(studioContractItems.contractId, info.item.contractId), lt(studioPlanningPersonnel.startsAt, end), gt(studioPlanningPersonnel.endsAt, start))).limit(1);
    if (conflict.length) throw new ApiError(409, `پرسنل «${person.fullName}» در این بازه برنامه دیگری دارد.`, "PERSONNEL_CONFLICT");
    if (!current.salaryRecordId) throw new ApiError(409, "پیوند مالی دستمزد این تخصیص ناقص است.");
    const [salary] = await tx.select().from(personnelSalaryRecords).where(eq(personnelSalaryRecords.id, current.salaryRecordId)).for("update").limit(1);
    if (!salary) throw new ApiError(409, "رکورد دستمزد یافت نشد.");
    if (salary.financialStatus === "posted" || salary.paymentStatus === "paid") throw new ApiError(409, "تخصیصی که دستمزد آن پرداخت شده قابل تغییر نیست؛ ابتدا اصلاح مالی ثبت کنید.");
    await tx.update(personnelSalaryRecords).set({ personnelId, rateAmount: wage.toFixed(2), totalCalculated: wage.toFixed(2), updatedAt: new Date() }).where(eq(personnelSalaryRecords.id, salary.id));
    await recognizePlanningObligation(tx, actor, { sourceType: "personnel_wage", sourceId: salary.id, projectId: info.project.projectId, title: `دستمزد ${person.fullName} برای ${info.item.title}`, category: "salary", amount: wage, dueDate: end });
    const [updated] = await tx.update(studioPlanningPersonnel).set({ personnelId, startsAt: start, endsAt: end, wageSnapshot: wage.toFixed(2), notes: cleanText(value.notes, "توضیحات"), assignedById: actor.employeeId, updatedAt: new Date() }).where(eq(studioPlanningPersonnel.id, assignmentId)).returning();
    await logAuditEvent("PLANNING_PERSONNEL_UPDATED", "studio_contract_item", itemId, { assignmentId, before: current, after: updated }, { userId: actor.employeeId, employeeId: actor.employeeId, userName: actor.employeeName }, tx);
    return updated;
  });
}

export async function deletePersonnelAssignment(actor: EmployeeContext, itemId: string, assignmentId: string) {
  assertUuid(assignmentId);
  return db.transaction(async (tx) => {
    const info = await approvedItem(tx, itemId); await assertPlanningScope(actor, info.project);
    const [current] = await tx.select().from(studioPlanningPersonnel).where(and(eq(studioPlanningPersonnel.id, assignmentId), eq(studioPlanningPersonnel.contractItemId, itemId))).for("update").limit(1);
    if (!current) throw new ApiError(404, "تخصیص پرسنل یافت نشد.");
    if (current.salaryRecordId) {
      const [salary] = await tx.select().from(personnelSalaryRecords).where(eq(personnelSalaryRecords.id, current.salaryRecordId)).for("update").limit(1);
      if (salary && (salary.financialStatus === "posted" || Number(salary.paymentId ? 1 : 0) > 0)) throw new ApiError(409, "تخصیصی که دستمزد آن پرداخت شده قابل حذف نیست.");
      const [link] = await tx.select().from(atelierExpenseSources).where(and(eq(atelierExpenseSources.sourceType, "personnel_wage"), eq(atelierExpenseSources.sourceId, current.salaryRecordId))).limit(1);
      if (link) { await tx.delete(atelierExpenseSources).where(eq(atelierExpenseSources.id, link.id)); await tx.delete(expenses).where(and(eq(expenses.id, link.expenseId), eq(expenses.paidAmount, "0"))); }
      await tx.delete(studioPlanningPersonnel).where(eq(studioPlanningPersonnel.id, assignmentId));
      if (salary) await tx.delete(personnelSalaryRecords).where(eq(personnelSalaryRecords.id, salary.id));
    } else await tx.delete(studioPlanningPersonnel).where(eq(studioPlanningPersonnel.id, assignmentId));
    await logAuditEvent("PLANNING_PERSONNEL_DELETED", "studio_contract_item", itemId, { assignmentId, before: current }, { userId: actor.employeeId, employeeId: actor.employeeId, userName: actor.employeeName }, tx);
    return current;
  });
}

export async function assignEquipmentToItem(
  actor: EmployeeContext,
  itemId: string,
  value: Record<string, unknown>,
) {
  const equipmentId = String(value.equipmentId || "");
  assertUuid(equipmentId);
  const start = validDate(value.startsAt, "زمان شروع"),
    end = validDate(value.endsAt, "زمان پایان");
  if (end <= start)
    throw new ApiError(400, "زمان پایان باید بعد از شروع باشد.");
  return db.transaction(async (tx) => {
    await lockScheduleResources(tx, [equipmentId], []);
      const info = await approvedItem(tx, itemId);
      await assertPlanningScope(actor, info.project);
    const [prior] = await tx
      .select()
      .from(equipmentReservations)
      .where(
        and(
          eq(equipmentReservations.contractItemId, itemId),
          eq(equipmentReservations.equipmentId, equipmentId),
        ),
      )
      .limit(1);
    if (value.expectedNewAssignment === true && prior) throw new ApiError(409, "این تخصیص بعد از پیش‌نمایش ثبت شده است.");
    await assertEquipmentScheduleAvailable(
      tx,
      equipmentId,
      start,
      end,
      prior?.id,
    );
    const values = {
      equipmentId,
      studioProjectId: info.project.id,
      contractItemId: itemId,
      reservedFrom: start,
      reservedTo: end,
      status: "reserved",
      notes: cleanText(value.notes, "توضیحات"),
      updatedAt: new Date(),
    };
    const [row] = prior
      ? await tx
          .update(equipmentReservations)
          .set(values)
          .where(eq(equipmentReservations.id, prior.id))
          .returning()
      : await tx.insert(equipmentReservations).values(values).returning();
    await logProjectTimeline(
      info.project.id,
      {
        actionType: "EQUIPMENT_RESERVED",
        title: `تخصیص تجهیزات به ${info.item.title}`,
        authorName: actor.employeeName,
        actorEmployeeId: actor.employeeId,
        metadata: { contractItemId: itemId, equipmentId },
      },
      tx,
    );
    await logAuditEvent(
      "PLANNING_EQUIPMENT_ASSIGNED",
      "studio_contract_item",
      itemId,
      { equipmentId, startsAt: start, endsAt: end },
      {
        userId: actor.employeeId,
        employeeId: actor.employeeId,
        userName: actor.employeeName,
      },
      tx,
    );
    return row;
  });
}

export async function updateEquipmentAssignment(actor: EmployeeContext, itemId: string, assignmentId: string, value: Record<string, unknown>) {
  assertUuid(assignmentId); const equipmentId = String(value.equipmentId || ""); assertUuid(equipmentId);
  const start = validDate(value.startsAt, "زمان شروع"), end = validDate(value.endsAt, "زمان پایان");
  if (end <= start) throw new ApiError(400, "زمان پایان باید بعد از شروع باشد.");
  return db.transaction(async (tx) => {
    const info = await approvedItem(tx, itemId); await assertPlanningScope(actor, info.project);
    const [current] = await tx.select().from(equipmentReservations).where(and(eq(equipmentReservations.id, assignmentId), eq(equipmentReservations.contractItemId, itemId))).for("update").limit(1);
    if (!current) throw new ApiError(404, "تخصیص تجهیزات یافت نشد.");
    await lockScheduleResources(tx, [...new Set([current.equipmentId, equipmentId])], []);
    await assertEquipmentScheduleAvailable(tx, equipmentId, start, end, assignmentId);
    const [updated] = await tx.update(equipmentReservations).set({ equipmentId, reservedFrom: start, reservedTo: end, notes: cleanText(value.notes, "توضیحات"), updatedAt: new Date() }).where(eq(equipmentReservations.id, assignmentId)).returning();
    await logAuditEvent("PLANNING_EQUIPMENT_UPDATED", "studio_contract_item", itemId, { assignmentId, before: current, after: updated }, { userId: actor.employeeId, employeeId: actor.employeeId, userName: actor.employeeName }, tx);
    return updated;
  });
}

export async function deleteEquipmentAssignment(actor: EmployeeContext, itemId: string, assignmentId: string) {
  assertUuid(assignmentId);
  return db.transaction(async (tx) => {
    const info = await approvedItem(tx, itemId); await assertPlanningScope(actor, info.project);
    const [current] = await tx.select().from(equipmentReservations).where(and(eq(equipmentReservations.id, assignmentId), eq(equipmentReservations.contractItemId, itemId))).for("update").limit(1);
    if (!current) throw new ApiError(404, "تخصیص تجهیزات یافت نشد.");
    await tx.delete(equipmentReservations).where(eq(equipmentReservations.id, assignmentId));
    await logAuditEvent("PLANNING_EQUIPMENT_DELETED", "studio_contract_item", itemId, { assignmentId, before: current }, { userId: actor.employeeId, employeeId: actor.employeeId, userName: actor.employeeName }, tx);
    return current;
  });
}

export async function addRentalRequirement(
  actor: EmployeeContext,
  itemId: string,
  value: Record<string, unknown>,
) {
  const title = cleanText(value.itemTitle, "نام تجهیزات اجاره‌ای", true, 160)!,
    start = validDate(value.neededAt, "تاریخ مورد نیاز"),
    end = validDate(
      value.returnAt,
      "تاریخ بازگشت",
      new Date(start.getTime() + 24 * 60 * 60 * 1000),
    );
  if (end <= start) throw new ApiError(422, "زمان بازگشت باید پس از تحویل تجهیز باشد.");
  const estimated = money(value.estimatedCost, "هزینه برآوردی");
  const idempotencyKey = typeof value.idempotencyKey === "string" ? cleanText(value.idempotencyKey, "شناسه درخواست", false, 180) : undefined;
  return db.transaction(async (tx) => {
    const info = await approvedItem(tx, itemId);
    await assertPlanningScope(actor, info.project);
    if (idempotencyKey) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"rental-requirement:" + idempotencyKey}, 0))`);
      const [prior] = await tx.select().from(rentalEquipment).where(eq(rentalEquipment.idempotencyKey, idempotencyKey)).limit(1);
      if (prior?.contractItemId === itemId) return prior;
      if (prior) throw new ApiError(409, "شناسهٔ درخواست اجاره قبلاً استفاده شده است.");
    }
    const [row] = await tx
      .insert(rentalEquipment)
      .values({
        studioProjectId: info.project.id,
        contractItemId: itemId,
        itemTitle: title,
        idempotencyKey,
        rentalCompany:
          cleanText(value.supplierName, "اجاره‌دهنده", false, 180) ||
          "تعیین نشده",
        rentalCost: estimated.toFixed(2),
        pickupDate: start,
        returnDate: end,
        status: "planned",
        notes: cleanText(value.notes, "توضیحات"),
      })
      .returning();
    await recognizePlanningObligation(tx, actor, {
      sourceType: "rental", sourceId: row.id, projectId: info.project.projectId,
      title: `اجاره ${title} برای ${info.item.title}`, category: "rental", amount: estimated, dueDate: start,
    });
    await logProjectTimeline(
      info.project.id,
      {
        actionType: "RENTAL_REQUIRED",
        title: `نیاز به اجاره ${title}`,
        description: `این وسیله باید برای تاریخ برنامه تهیه شود.`,
        authorName: actor.employeeName,
        actorEmployeeId: actor.employeeId,
        metadata: { rentalId: row.id, contractItemId: itemId },
      },
      tx,
    );
    await logAuditEvent(
      "RENTAL_REQUIREMENT_CREATED",
      "rental_equipment",
      row.id,
      { contractItemId: itemId, pickupDate: start },
      {
        userId: actor.employeeId,
        employeeId: actor.employeeId,
        userName: actor.employeeName,
      },
      tx,
    );
    return row;
  });
}
export async function markRentalAsRented(
  actor: EmployeeContext,
  rentalId: string,
  finalCost?: unknown,
) {
  assertUuid(rentalId);
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(rentalEquipment)
      .where(eq(rentalEquipment.id, rentalId))
      .for("update")
      .limit(1);
    if (!current) throw new ApiError(404, "نیاز اجاره یافت نشد.");
    if (!current.studioProjectId) throw new ApiError(422, "اتصال قرارداد برای این نیاز اجاره کامل نیست.");
    const [project] = await tx.select().from(studioProjects).where(eq(studioProjects.id, current.studioProjectId)).limit(1);
    if (!project) throw new ApiError(404, "برنامه مرتبط با تجهیزات اجاره‌ای یافت نشد.");
    await assertPlanningScope(actor, project);
    if (current.status === "rented") return current;
    const patch = {
      status: "rented",
      markedRentedAt: new Date(),
      markedRentedById: actor.employeeId,
      rentalCost:
        finalCost === undefined
          ? current.rentalCost
          : money(finalCost, "هزینه نهایی").toFixed(2),
      updatedAt: new Date(),
    };
    const [row] = await tx
      .update(rentalEquipment)
      .set(patch)
      .where(eq(rentalEquipment.id, rentalId))
      .returning();
    await recognizePlanningObligation(tx, actor, {
      sourceType: "rental", sourceId: row.id, projectId: project.projectId,
      title: `اجاره ${row.itemTitle}`, category: "rental", amount: Number(row.rentalCost), dueDate: row.pickupDate,
    });
    await logAuditEvent(
      "RENTAL_MARKED_RENTED",
      "rental_equipment",
      rentalId,
      { contractItemId: row.contractItemId, finalCost: row.rentalCost },
      {
        userId: actor.employeeId,
        employeeId: actor.employeeId,
        userName: actor.employeeName,
      },
      tx,
    );
    return row;
  });
}

export async function getAtelierConfigState() {
  const [settings] = await db
    .select({ config: systemSettings.atelierConfig, updatedAt: systemSettings.updatedAt })
    .from(systemSettings)
    .where(eq(systemSettings.id, "main_config"))
    .limit(1);
  return { config: (settings?.config || {}) as Record<string, unknown>, revision: settings?.updatedAt?.toISOString() ?? null };
}
export async function getAtelierConfig() {
  return (await getAtelierConfigState()).config;
}
export async function saveAtelierConfig(
  actor: EmployeeContext,
  value: unknown,
  expectedRevision?: string | null,
) {
  const config =
    typeof value === "object" && value && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  checkedOfficialRange(config);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('atelier-config', 0))`);
    const contractSettings = recordOf(config.contract);
    const [before] = await tx.select({ config: systemSettings.atelierConfig }).from(systemSettings)
      .where(eq(systemSettings.id, "main_config")).limit(1);
    const priorFields = recordOf(recordOf(before?.config).contract).customerFields;
    if (contractSettings.customerFields === undefined && priorFields !== undefined) {
      config.contract = { ...contractSettings, customerFields: priorFields };
    } else if (contractSettings.customerFields !== undefined) {
      try {
        const fields = contractCustomerFields(config);
        if (JSON.stringify(fields) !== JSON.stringify(contractCustomerFields(before?.config)) &&
          !await canAccessPermission(actor, "admin.settings")) {
          throw new ApiError(403, "تغییر فیلدهای اطلاعات مشتری به دسترسی مدیر نیاز دارد.");
        }
        const keys = new Set(fields.map(field => field.key));
        const retained = contractCustomerFields(before?.config)
          .filter(field => isCustomCustomerField(field.key) && !keys.has(field.key))
          .map(field => ({ ...field, visible: false, required: false }));
        config.contract = { ...contractSettings, customerFields: [...fields, ...retained] };
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(422, (error as Error).message);
      }
    }
    if (expectedRevision !== undefined) {
      const [current] = await tx.select({ updatedAt: systemSettings.updatedAt }).from(systemSettings)
        .where(eq(systemSettings.id, "main_config")).for("update").limit(1);
      if ((current?.updatedAt?.toISOString() ?? null) !== expectedRevision) {
        throw new ApiError(409, "تنظیمات پس از تهیه پیشنهاد تغییر کرده است. پیش‌نمایش تازه‌ای تهیه کنید.", "AI_RECORD_REVISION_CHANGED");
      }
    }
    const [row] = await tx
      .insert(systemSettings)
      .values({ id: "main_config", atelierConfig: config })
      .onConflictDoUpdate({
        target: systemSettings.id,
        set: { atelierConfig: config, updatedAt: new Date() },
      })
      .returning();
    await logAuditEvent(
      "ATELIER_SETTINGS_UPDATED",
      "settings",
      "main_config",
      { sections: Object.keys(config) },
      {
        userId: actor.employeeId,
        employeeId: actor.employeeId,
        userName: actor.employeeName,
      },
      tx,
    );
    return row.atelierConfig;
  });
}
