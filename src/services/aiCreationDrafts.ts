import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { ApiError } from "@/lib/apiError";
import { assertAIAdministrator, canAccessPermission, type EmployeeContext } from "./access";
import { normalizeBusinessText } from "./aiBusinessReads";
import { isCreation, normalizeIranianPhone, type CreationOperation } from "./aiCreations";
import { AmbiguousAIReference, findAIReferenceMatches } from "./aiReferences";
import { AI_OPERATIONS, prepareAIOperation } from "./aiOperations";

type DraftOperation = CreationOperation | "customer_update";
const isDraftOperation = (operation: string): operation is DraftOperation => operation === "customer_update" || isCreation(operation);
const questions: Record<DraftOperation, Record<string, string>> = {
  customer_update: { customerRef: "نام مشتری چیست؟", mobile: "شماره همراه جدید مشتری چیست؟" },
  personnel_create: { fullName: "نام پرسنل چیست؟", mobile: "شماره همراه پرسنل چیست؟", primaryRole: "نقش کاری پرسنل چیست؟" },
  equipment_create: { title: "عنوان تجهیز چیست؟", category: "دستهٔ تجهیز چیست؟" },
  customer_create: { name: "نام مشتری چیست؟", mobile: "شماره همراه مشتری چیست؟" },
  reservation_create: { customerRef: "رزرو برای کدام مشتری است؟ نام یا شماره همراه را بنویسید.", date: "تاریخ و ساعت رزرو را مشخص کنید.", title: "عنوان رزرو چیست؟" },
  contract_create: { customerRef: "پیش‌قرارداد برای کدام مشتری است؟ نام یا شماره همراه را بنویسید.",
    projectTypeRef: "عنوان نوع قرارداد در تنظیمات چیست؟", date: "تاریخ و ساعت اجرای برنامه را مشخص کنید.",
    itemRef: "عنوان خدمت یا پکیج فعال را بنویسید." },
};
const headlines = { customer_update: "ویرایش شماره همراه مشتری", customer_create: "ثبت مشتری", reservation_create: "ثبت رزرو", contract_create: "ثبت پیش‌قرارداد", personnel_create: "ثبت پرسنل", equipment_create: "ثبت تجهیز" };

type Draft = { id: string; operation: DraftOperation; values: Record<string, string>; revision: string };
export function recognizeCreation(text: string): CreationOperation | undefined {
  const clean = normalizeBusinessText(text);
  if (!/ثبت|ایجاد|بساز|اضافه/.test(clean) || !/جدید|تازه/.test(clean) || /نکن|نمی خواهم/.test(clean)) return;
  if (/قرارداد/.test(clean)) return "contract_create";
  if (/رزرو/.test(clean)) return "reservation_create";
  if (/مشتری/.test(clean)) return "customer_create";
  if (/پرسنل|همکار/.test(clean)) return "personnel_create";
  if (/تجهیز/.test(clean)) return "equipment_create";
}
async function allowDraft(actor: EmployeeContext, operation: DraftOperation) {
  assertAIAdministrator(actor);
  if (!actor.permissions.has("*") || !await canAccessPermission(actor, AI_OPERATIONS[operation].permission)) throw new ApiError(403, "دسترسی ثبت این رکورد را ندارید.");
}
async function loadDraft(actor: EmployeeContext) {
  const { rows } = await db.execute(sql`SELECT id, operation, parameters, xmin::text AS revision FROM atelier_ai_actions
    WHERE actor_id=${actor.employeeId}::uuid AND status='conversation_draft' AND expires_at > now() ORDER BY updated_at DESC LIMIT 1`);
  if (!rows[0] || !isDraftOperation(String(rows[0].operation))) return null;
  const row = rows[0] as unknown as { id: string; operation: DraftOperation; parameters: Record<string, string>; revision: string };
  return { id: row.id, operation: row.operation, values: row.parameters, revision: row.revision };
}
function pendingField(draft: Draft) {
  return Object.keys(questions[draft.operation]).find(key => !draft.values[key]);
}
type DraftChoice = { id: string; label: string; hint: string };
function draftView(draft: Draft, message?: string, choices?: DraftChoice[]) {
  const missing = pendingField(draft);
  return { id: draft.id, label: headlines[draft.operation], choices, reply: message ?? (missing ? questions[draft.operation][missing] : "اطلاعات لازم جمع شده است. پیش‌نمایش را بررسی کنید.") };
}
export async function activeCreationDraft(actor: EmployeeContext) {
  assertAIAdministrator(actor);
  const draft = await loadDraft(actor);
  if (!draft) return null;
  await allowDraft(actor, draft.operation);
  return draftView(draft);
}
export async function cancelCreationDraft(actor: EmployeeContext) {
  assertAIAdministrator(actor);
  await db.execute(sql`DELETE FROM atelier_ai_actions WHERE actor_id=${actor.employeeId}::uuid AND status='conversation_draft'`);
}
export async function startCreationDraft(actor: EmployeeContext, operation: DraftOperation, values: Record<string, string> = {}) {
  await allowDraft(actor, operation);
  const draft = { id: randomUUID(), operation, values, revision: "" };
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"ai-draft:" + actor.employeeId}, 0))`);
    await tx.execute(sql`DELETE FROM atelier_ai_actions WHERE actor_id=${actor.employeeId}::uuid AND status='conversation_draft'`);
    await tx.execute(sql`INSERT INTO atelier_ai_actions(id, actor_id, operation, parameters, status, expires_at)
      VALUES (${draft.id}::uuid, ${actor.employeeId}::uuid, ${operation}, ${JSON.stringify(values)}::jsonb, 'conversation_draft', now() + interval '30 minutes')`);
  });
  return draftView(draft);
}

export async function continueCreationDraft(actor: EmployeeContext, draftId: string, text: string, selectedCustomer?: string) {
  assertAIAdministrator(actor);
  const draft = await loadDraft(actor);
  if (!draft || draft.id !== draftId) throw new ApiError(409, "پیش‌نویس این گفتگو تغییر کرده یا منقضی شده است. صفحه را تازه کنید.");
  await allowDraft(actor, draft.operation);
  const current = pendingField(draft);
  const correction = text.match(/^اصلاح\s+([^:：]+)[:：]\s*(.+)$/u);
  const key = correction ? Object.keys(questions[draft.operation]).find(name => questions[draft.operation][name].startsWith(correction[1].trim())) : current;
  if (correction && !key) return { draft: draftView(draft, "عنوان فیلد را بررسی کنید. می‌توانید پیش‌نویس را لغو کنید و از ابتدا شروع کنید.") };
  if (selectedCustomer) {
    if (!draft.values.customerRef) throw new ApiError(409, "پیشنهاد انتخاب مشتری در این پیش‌نویس در دسترس نیست.");
    const matches = await findAIReferenceMatches("customer", "مشتری", undefined, draft.values.customerRef);
    const chosen = matches.find(match => match.id === selectedCustomer);
    if (!chosen?.reference) throw new ApiError(409, "مشتری انتخاب‌شده دیگر در دسترس نیست.");
    draft.values.customerRef = chosen.reference;
  } else if (key) {
    const value = (correction?.[2] ?? text).trim();
    if (!value || value.length > 200) return { draft: draftView(draft, "پاسخ کوتاه‌تری برای این فیلد وارد کنید.") };
    const combination = key === "customerRef"
      ? normalizeBusinessText(value).match(/^(?:برای\s+)?(.+?)[،,]\s*((?:امروز|فردا|دیروز|\d{4}[/-]).*ساعت.+)$/u)
      : null;
    if (combination) {
      draft.values.customerRef = combination[1].trim();
      draft.values.date = combination[2].trim();
    } else {
      draft.values[key] = key === "title" ? value.replace(/^برای\s+/u, "") : key === "customerRef" ? value.replace(/^برای\s+/u, "") : value;
    }
  }
  const { rows } = await db.execute(sql`UPDATE atelier_ai_actions SET parameters=${JSON.stringify(draft.values)}::jsonb,
    updated_at=now(), expires_at=now() + interval '30 minutes'
    WHERE id=${draft.id}::uuid AND actor_id=${actor.employeeId}::uuid AND status='conversation_draft'
    AND expires_at > now() AND xmin::text=${draft.revision} RETURNING xmin::text AS revision`);
  if (!rows.length) throw new ApiError(409, "پیش‌نویس تغییر کرده است. آخرین وضعیت آن را دوباره بررسی کنید.");
  if (pendingField(draft)) return { draft: draftView(draft) };

  // Only one concurrent request may promote this draft to a confirmation.
  const claim = await db.execute(sql`UPDATE atelier_ai_actions SET status='conversation_preparing'
    WHERE id=${draft.id}::uuid AND actor_id=${actor.employeeId}::uuid AND status='conversation_draft'
      AND expires_at > now() AND xmin::text=${String(rows[0].revision)} RETURNING id`);
  if (!claim.rows.length) throw new ApiError(409, "پیش‌نویس هم‌زمان در حال بررسی است.");
  try {
    const prepared = await prepareAIOperation(actor, draft.operation, draft.operation === "customer_update"
      ? { targetRef: draft.values.customerRef, input: { mobile: normalizeIranianPhone(draft.values.mobile) } }
      : { input: draft.values });
    await db.execute(sql`DELETE FROM atelier_ai_actions WHERE id=${draft.id}::uuid AND actor_id=${actor.employeeId}::uuid AND status='conversation_preparing'`);
    return { draft: null, ...prepared };
  } catch (error) {
    await db.execute(sql`UPDATE atelier_ai_actions SET status='conversation_draft' WHERE id=${draft.id}::uuid
      AND actor_id=${actor.employeeId}::uuid AND status='conversation_preparing'`);
    if (error instanceof AmbiguousAIReference && error.kind === "customer") {
      const choices = error.matches.map(match => ({ id: match.id, label: match.label, hint: match.reference ? `پایان شماره ${match.reference.slice(-4)}` : "" }));
      return { draft: draftView(draft, "کدام مشتری را انتخاب می‌کنید؟", choices) };
    }
    if (!(error instanceof ApiError)) throw error;
    const fields = Object.keys(questions[draft.operation]).map(field => questions[draft.operation][field].split(" ")[0]);
    return { draft: draftView(draft, `${error.message} برای اصلاح، «اصلاح ${fields.join("، ")}: مقدار جدید» را با عنوان یک فیلد وارد کنید.`) };
  }
}
