import { listProjectTypes } from "./studio/finalWorkflow";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { ApiError, assertUuidWithMessage } from "@/lib/apiError";
import { assertAIAdministrator, canAccessPermission, type EmployeeContext } from "./access";
import { normalizeBusinessText } from "./aiBusinessReads";
import { activeDraftCatalog, resolveDraftCatalog, readContractDraftPricing, contractDraftDiscount, contractTypeSelection, getCreationPreview, isCreation, normalizeIranianPhone, readCreationDate, type CreationOperation } from "./aiCreations";
import { AmbiguousAIReference, findAIReferenceMatches } from "./aiReferences";
import { formatMoney, getBusinessDateTimeParts } from "@/lib/dateUtils";
import { customerReference, contractFinanceCommand, relativeInstallments, scheduleParts } from "./aiDraftInput";
import { fixedMoney, moneyUnits, parseInstallmentDates } from "@/lib/contractPaymentPlan";
import { operationSchema } from "./aiProposalSchema";
import { AI_OPERATIONS, prepareAIOperation } from "./aiOperations";

const editKinds = {contract_update:"contract",reservation_update:"reservation",personnel_update:"personnel",equipment_update:"equipment",settings_update:null} as const;
type EditDraft = keyof typeof editKinds;
export const isEditDraft = (operation:string): operation is EditDraft => Object.hasOwn(editKinds,operation);
type DraftOperation = CreationOperation | "customer_update" | EditDraft;
const isDraftOperation = (operation: string): operation is DraftOperation => operation === "customer_update" || isEditDraft(operation) || isCreation(operation);
const editQuestions={targetRef:"نام یا شمارهٔ کدام رکورد را می‌خواهید تغییر دهید؟",editField:"کدام فیلد را می‌خواهید تغییر دهید؟",editValue:"مقدار جدید را وارد کنید."};
const planQuestions = { contractRef: "شماره قرارداد تأییدشده چیست؟", itemRef: "عنوان آیتم قرارداد چیست؟", resourceRef: "نام تجهیز یا پرسنل چیست؟",
  start: "تاریخ و ساعت شروع را مشخص کنید.", end: "تاریخ و ساعت پایان را مشخص کنید." };
const questions: Record<DraftOperation, Record<string, string>> = {
  contract_update:editQuestions,reservation_update:editQuestions,personnel_update:editQuestions,equipment_update:editQuestions,settings_update:editQuestions,
  planning_equipment_assign: planQuestions,
  planning_rental_create: { contractRef: planQuestions.contractRef, itemRef: planQuestions.itemRef, itemTitle: "تجهیز اجاره‌ای چیست؟",
    supplierName: "نام اجاره‌دهنده چیست؟", start: "تاریخ و ساعت تحویل تجهیز را مشخص کنید.", end: "تاریخ و ساعت بازگشت تجهیز را مشخص کنید.",
    estimatedCost: "برآورد هزینه اجاره به تومان چیست؟" },
  planning_personnel_assign: { ...planQuestions, wage: "دستمزد توافق‌شده به تومان چقدر است؟" },
  calendar_event_create: { title: "عنوان رویداد چیست؟", start: "تاریخ و ساعت شروع را مشخص کنید.", end: "تاریخ و ساعت پایان را مشخص کنید.", eventType: "نوع رویداد چیست؟ مثلاً مشاوره یا تحویل." },
  daily_visit_create: { customerRef: "مراجعه برای کدام مشتری است؟", date: "تاریخ و ساعت مراجعه را مشخص کنید.", title: "عنوان آیتم سادهٔ مراجعه در تنظیمات چیست؟" },
  customer_update: { customerRef: "نام مشتری چیست؟", mobile: "شماره همراه جدید مشتری چیست؟" },
  personnel_create: { fullName: "نام پرسنل چیست؟", mobile: "شماره همراه پرسنل چیست؟", primaryRole: "نقش کاری پرسنل چیست؟" },
  equipment_create: { title: "عنوان تجهیز چیست؟", category: "دستهٔ تجهیز چیست؟" },
  customer_create: { name: "نام مشتری چیست؟", mobile: "شماره همراه مشتری چیست؟" },
  reservation_create: { customerRef: "رزرو برای کدام مشتری است؟ نام یا شماره همراه را بنویسید.", date: "تاریخ و ساعت رزرو را مشخص کنید.", title: "عنوان رزرو چیست؟" },
  contract_create: { customerRef: "پیش‌قرارداد برای کدام مشتری است؟ نام یا شماره همراه را بنویسید.",
    projectTypeRef: "عنوان نوع قرارداد در تنظیمات چیست؟", date: "تاریخ و ساعت اجرای برنامه را مشخص کنید.",
    itemRef: "عنوان خدمت یا پکیج فعال را بنویسید." },
};
const headlines = { contract_update:"ویرایش قرارداد",reservation_update:"ویرایش رزرو",personnel_update:"ویرایش پرسنل",equipment_update:"ویرایش تجهیز",settings_update:"ویرایش تنظیمات آتلیه",planning_rental_create: "ثبت نیاز به اجاره", planning_equipment_assign: "تخصیص تجهیز", planning_personnel_assign: "تخصیص پرسنل", daily_visit_create: "ثبت مراجعه", calendar_event_create: "ثبت رویداد تقویم", customer_update: "ویرایش شماره همراه مشتری", customer_create: "ثبت مشتری", reservation_create: "ثبت رزرو", contract_create: "ثبت پیش‌قرارداد", personnel_create: "ثبت پرسنل", equipment_create: "ثبت تجهیز" };

type Draft = { id: string; operation: DraftOperation; values: Record<string, string>; revision: string };
const usesGenericEditor = (draft: Draft) => isEditDraft(draft.operation) || (draft.operation === "customer_update" && draft.values._genericEdit === "yes");
const editTarget = (operation: DraftOperation) => operation === "customer_update" ? "customer" : isEditDraft(operation) ? editKinds[operation] : null;

export function recognizeCreation(text: string): CreationOperation | undefined {
  const clean = normalizeBusinessText(text);
  if (!/ثبت|ایجاد|بساز|اضافه/.test(clean) || !/جدید|تازه/.test(clean) || /نکن|نمی خواهم|^(?:آیا|چرا|چطور|چگونه)/u.test(clean)) return;
  if (/قرارداد/.test(clean)) return "contract_create";
  if (/مراجعه/.test(clean)) return "daily_visit_create";
  if (/رویداد/.test(clean)) return "calendar_event_create";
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
async function fieldsForDraft(draft: Draft) {
  const generic = usesGenericEditor(draft);
  const fields: Record<string,string> = { ...(generic ? editQuestions : questions[draft.operation]) };
  if (generic) {
    if (!editTarget(draft.operation)) delete fields.targetRef;
    const inputs=operationSchema(draft.operation)?.input ?? {};
    const field=draft.values.editField;
    if (field && inputs[field]) fields.editValue = `مقدار جدید «${inputs[field].label}» چیست؟`;
    else fields.editField = `کدام فیلد را تغییر دهیم؟ ${Object.values(inputs).map(field=>field.label).join("، ")}`;
  }
  if (draft.operation === "contract_create" && draft.values.projectTypeRef) {
    try {
      const { fields: configured } = await contractTypeSelection(draft.values.projectTypeRef);
      for (const field of configured) {
        if (field.required) fields[`meta:${field.key}`] = `${field.label} را وارد کنید.`;
      }
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      // The persisted contract type may have been changed or disabled.
      delete draft.values.projectTypeRef;
    }
  }
  if (draft.operation === "contract_create") {
    if (draft.values.manualAmount || draft.values.manualTitle) {
      delete fields.itemRef;
      fields.manualTitle = "عنوان قلم دستی را وارد کنید.";
      fields.manualAmount = "مبلغ قلم دستی به تومان را وارد کنید.";
    }
    if (draft.values._discount && !draft.values.discountPercent) fields.discount = "مبلغ تخفیف چقدر است؟ می‌توانید درصد را هم بگویید.";
    if (draft.values._deposit) fields.expectedDeposit = "مبلغ بیعانهٔ موردانتظار چقدر است؟";
    if (draft.values.installmentCount) fields.installmentDates = "سررسید اقساط را مشخص کنید. مثلاً «هر ماه همین روز». برای ماه کوتاه‌تر، آخرین روز ماه در نظر گرفته می‌شود.";
  }
  if (["reservation_create","contract_create"].includes(draft.operation) && draft.values._day && !draft.values._time) {
    fields.date = "ساعت چند؟";
  }
  return fields;
}
const optionalContract = { discount: "تخفیف", discountPercent: "درصد تخفیف", expectedDeposit: "بیعانه",
  installmentCount: "تعداد اقساط", installmentDates: "سررسید اقساط", manualTitle: "عنوان قلم دستی", manualAmount: "مبلغ قلم دستی",
  executionLocation: "محل اجرا", notes: "یادداشت" };

function contractInput(values: Record<string, string>, text: string) {
  const clean = normalizeBusinessText(text);
  const fields: Record<string, string> = {};
  const labels = Object.entries(optionalContract);
  for (const piece of clean.split(/[;؛\n]/)) {
    const named = piece.trim().match(/^([^:：]+)[:：]\s*(.+)$/u);
    const field = named && labels.find(([, label]) => label === named[1].trim());
    if (field && named) fields[field[0]] = named[2].trim();
  }
  const currency = "(\\d[\\d,٬]*(?:[.٫]\\d{1,2})?(?:\\s+(?:میلیون|هزار))?(?:\\s+تومان)?)";
  if (!fields.manualAmount) fields.manualAmount = clean.match(new RegExp(`(?:مبلغ(?:ش| قرارداد)?|قیمت)\\s+${currency}`, "u"))?.[1] ?? "";
  if (!fields.expectedDeposit) fields.expectedDeposit = clean.match(new RegExp(`${currency}\\s+بیعانه`, "u"))?.[1]
    ?? clean.match(new RegExp(`بیعانه(?:\\s+موردانتظار)?\\s+${currency}`, "u"))?.[1] ?? "";
  if (!fields.discount) fields.discount = clean.match(new RegExp(`${currency}\\s+تخفیف`, "u"))?.[1]
    ?? (!/درصد/u.test(clean) ? clean.match(new RegExp(`تخفیف\\s+${currency}`, "u"))?.[1] : undefined) ?? "";
  if (!fields.discountPercent) fields.discountPercent = clean.match(/(\d{1,3}(?:[.٫]\d{1,2})?)\s*درصد\s+تخفیف/u)?.[1] ?? "";
  const count = clean.match(/(\d{1,2}|دو|سه|چهار|پنج|شش)\s*قسط/u)?.[1];
  if (/تخفیف/u.test(clean)) fields._discount = "yes";
  if (/بیعانه/u.test(clean)) fields._deposit = "yes";
  if (count) fields.installmentCount = ({دو:"2",سه:"3",چهار:"4",پنج:"5",شش:"6"})[count as "دو"] ?? count;
  const command = contractFinanceCommand(text);
  const result = { ...values, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value)), ...command.values };
  if (command.values.discountPercent) delete result.discount;
  for (const key of command.clear) delete result[key];
  return result;
}

export function startReservationFields(text: string) {
  const clean = normalizeBusinessText(text);
  const target = clean.match(/(?:مشتری\s*[:：]|برای)\s*(.+?)(?=\s+(?:فردا|پس|امروز|ساعت|ثبت|ایجاد)|[،,؛]|$)/u)?.[1];
  const title = clean.match(/عنوان(?: رزرو)?\s*[:：]\s*([^،,؛]+)/u)?.[1]?.trim();
  return { ...(target && !/^(?:فردا|پس فردا|امروز|ساعت|\d)/u.test(target) ? {customerRef:target.trim()} : {}), ...(title ? {title} : {}), ...dateFields(clean, {}) };
}
function dateFields(text: string, previous: Record<string,string>, short = false) {
  if (/^\d{4}-\d{2}-\d{2}T/u.test(text)) return {date:readCreationDate(text).toISOString()};
  const parsed = scheduleParts(text, short);
  if (!parsed.day && !parsed.time) return {};
  const day = parsed.day ?? previous._day;
  const time = parsed.time ?? previous._time;
  if (parsed.invalidInterval) throw new ApiError(422,"زمان پایان باید پس از زمان شروع باشد.");
  // Resolve a relative day when it is first supplied so that midnight does not change it.
  const instant = day ? readCreationDate(`${day} ساعت ۱۲:۰۰`) : null;
  const parts = instant ? getBusinessDateTimeParts(instant) : null;
  const civil = parts ? `${parts.year}/${parts.month}/${parts.day}` : undefined;
  return { ...(civil ? {_day:civil} : {}), ...(time ? {_time:time} : {}),
    ...(civil && time ? {date:readCreationDate(`${civil} ساعت ${time}`).toISOString()} : {}), ...(parsed.duration ? {duration:parsed.duration} : {}) };
}

export function startContractFields(text: string) {
  const clean = normalizeBusinessText(text);
  const customer = clean.match(/برای\s+(?:مشتری\s+)?(.+?)(?:[،,؛;]|\s+(?:ثبت|بساز|ایجاد)|$)/u)?.[1]?.trim();
  const scheduled=dateFields(clean,{});
  delete scheduled.duration;
  return contractInput({ ...(customer && customer !== "مشتری" ? { customerRef: customer } : {}), ...scheduled }, clean);
}

async function reservationAlternatives(draft: Draft) {
  if (!draft.values.date) return [];
  const start = readCreationDate(draft.values.date);
  const businessDay = getBusinessDateTimeParts(start);
  const options = [];
  for (let steps = 1; steps <= 12 && options.length < 3; steps++) {
    const option = new Date(+start + steps * 30 * 60000);
    if (getBusinessDateTimeParts(option).day !== businessDay.day) break;
    try {
      await getCreationPreview("reservation_create", { ...draft.values, customerRef: undefined, customerId:draft.values._customerId, date: option.toISOString() });
      options.push({ id: option.toISOString(), label: option.toLocaleTimeString("fa-IR", { timeZone: "Asia/Tehran", hour: "2-digit", minute: "2-digit" }), hint: "", kind: "time" as const });
    } catch (error) {
      if (!(error instanceof ApiError) || !["AI_RESERVATION_TIME_CONFLICT", "PERSONNEL_SCHEDULE_CONFLICT", "EQUIPMENT_ALREADY_RESERVED"].includes(error.code ?? "")) throw error;
    }
  }
  return options;
}

function pendingField(draft: Draft, fields = questions[draft.operation]) {
  return draft.values._financialError ? draft.values._invalid : Object.keys(fields).find(key => !draft.values[key] || key === "customerRef" && !draft.values._customerId);
}
type DraftChoice = { id: string; label: string; hint: string; kind?: "time" | "catalog" | "contractType" };
const labels: Record<string,string> = {_currentValue:"مقدار فعلی",installmentCount:"تعداد اقساط",customerRef:"مشتری",targetRef:"رکورد هدف",editValue:"مقدار جدید",mobile:"شماره همراه",name:"نام",projectTypeRef:"نوع قرارداد",itemRef:"پکیج و خدمت",date:"تاریخ و ساعت",title:"عنوان",duration:"مدت",discount:"تخفیف",discountPercent:"درصد تخفیف",expectedDeposit:"بیعانهٔ موردانتظار",installmentDates:"سررسید اقساط",manualTitle:"عنوان قلم دستی",manualAmount:"مبلغ قلم دستی"};
function draftView(draft: Draft, message?: string, choices?: DraftChoice[], fields = questions[draft.operation]) {
  const missing = pendingField(draft, fields);
  const summary = Object.entries(draft.values).filter(([key]) => Object.hasOwn(labels,key) || !draft.values.date && ["_day","_time"].includes(key)).map(([key,value]) => ({
    label:labels[key] ?? (key==="_day" ? "روز" : "ساعت"), value:key==="date" && value.includes("T") ? new Date(value).toLocaleString("fa-IR",{timeZone:"Asia/Tehran"}) : value,
  }));
  if (draft.values._pricing) {
    const pricing = JSON.parse(draft.values._pricing) as {label:string;value:string}[];
    summary.push(...pricing);
  }
  const reply = missing === "mobile" && draft.operation === "customer_update" && draft.values._customerId ? "مشتری پیدا شد. شماره همراه جدید را وارد کنید." : missing ? fields[missing] : "برای بررسی اعتبار و ساخت پیش‌نمایش، ادامه را بزنید.";
  return { id: draft.id, revision:draft.revision, label: usesGenericEditor(draft) && draft.operation==="customer_update" ? "ویرایش مشتری" : headlines[draft.operation], summary, missing: missing ? fields[missing] : null, choices, reply: message ?? draft.values._financialError ?? reply };
}
export async function activeCreationDraft(actor: EmployeeContext) {
  assertAIAdministrator(actor);
  const draft = await loadDraft(actor);
  if (!draft) return null;
  await allowDraft(actor, draft.operation);
  if (draft.operation==="contract_create") await refreshContractFinance(draft.values);
  return customerDraftView(draft,await fieldsForDraft(draft));
}
export async function cancelCreationDraft(actor: EmployeeContext, id?: string, revision?: string, suspend = false) {
  assertAIAdministrator(actor);
  const draft = await loadDraft(actor);
  if (!draft) return;
  if (id !== draft.id || revision !== draft.revision) throw new ApiError(409,"پیش‌نویس این گفتگو تغییر کرده است. صفحه را تازه کنید.","AI_DRAFT_STALE");
  const { rows } = await db.execute(sql`UPDATE atelier_ai_actions SET status=${suspend ? "conversation_suspended" : "conversation_cancelled"},updated_at=now()
    WHERE id=${id}::uuid AND actor_id=${actor.employeeId}::uuid AND status='conversation_draft' AND xmin::text=${revision} RETURNING id`);
  if (!rows.length) throw new ApiError(409,"پیش‌نویس هم‌زمان تغییر کرد.","AI_DRAFT_STALE");
  if (!suspend && draft.values._parentContract) return resumeCreationDraft(actor,undefined,undefined,true,draft.values._parentContract);
}
export async function resumeCreationDraft(actor: EmployeeContext, id?: string, revision?: string, contractOnly = false, selectedId?: string) {
  assertAIAdministrator(actor);
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"ai-draft:" + actor.employeeId}, 0))`);
    const current = await loadDraft(actor);
    if (current && (current.id !== id || current.revision !== revision)) throw new ApiError(409,"پیش‌نویس این گفتگو تغییر کرده است.","AI_DRAFT_STALE");
    const { rows } = await tx.execute(sql`SELECT id,operation FROM atelier_ai_actions WHERE actor_id=${actor.employeeId}::uuid AND status='conversation_suspended'
      AND expires_at>now() ${selectedId ? sql`AND id=${selectedId}::uuid` : sql``} ${contractOnly ? sql`AND operation='contract_create'` : sql``} ORDER BY updated_at DESC LIMIT 1 FOR UPDATE`);
    if (!rows[0] || !isDraftOperation(String(rows[0].operation))) return;
    await allowDraft(actor,String(rows[0].operation) as DraftOperation);
    if (current) {
      const suspended = await tx.execute(sql`UPDATE atelier_ai_actions SET status='conversation_suspended',updated_at=now()
        WHERE id=${current.id}::uuid AND actor_id=${actor.employeeId}::uuid AND status='conversation_draft' AND xmin::text=${current.revision} RETURNING id`);
      if (!suspended.rows.length) throw new ApiError(409,"پیش‌نویس هم‌زمان تغییر کرد.","AI_DRAFT_STALE");
    }
    await tx.execute(sql`UPDATE atelier_ai_actions SET status='conversation_draft',updated_at=now() WHERE id=${String(rows[0].id)}::uuid AND actor_id=${actor.employeeId}::uuid`);
  });
  return activeCreationDraft(actor);
}
export async function startCreationDraft(actor: EmployeeContext, operation: DraftOperation, values: Record<string, string> = {}, priorId?: string, priorRevision?: string) {
  await allowDraft(actor, operation);
  const draft = { id: randomUUID(), operation, values, revision: "" };
  if (values.mobile) {
    const phone=normalizeIranianPhone(values.mobile.replace(/[.!،؟]+$/u,""));
    if (/^09\d{9}$/.test(phone)) values.mobile=phone;
    else delete values.mobile;
  }
  if (values.customerRef) await resolveDraftCustomer(draft);
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"ai-draft:" + actor.employeeId}, 0))`);
    const current = await loadDraft(actor);
    if (current ? (current.id !== priorId || current.revision !== priorRevision) : Boolean(priorId)) throw new ApiError(409,"پیش‌نویس این گفتگو تغییر کرده است. صفحه را تازه کنید.","AI_DRAFT_STALE");
    if (current) {
      const updated = await tx.execute(sql`UPDATE atelier_ai_actions SET status='conversation_suspended',updated_at=now()
        WHERE id=${current.id}::uuid AND actor_id=${actor.employeeId}::uuid AND status='conversation_draft' AND xmin::text=${current.revision} RETURNING id`);
      if (!updated.rows.length) throw new ApiError(409,"پیش‌نویس هم‌زمان تغییر کرد.","AI_DRAFT_STALE");
    }
    const result = await tx.execute(sql`INSERT INTO atelier_ai_actions(id, actor_id, operation, parameters, status, expires_at)
      VALUES (${draft.id}::uuid, ${actor.employeeId}::uuid, ${operation}, ${JSON.stringify(values)}::jsonb, 'conversation_draft', now() + interval '30 minutes') RETURNING xmin::text AS revision`);
    draft.revision=String(result.rows[0].revision);
  });
  const fields = await fieldsForDraft(draft);
  if (!pendingField(draft,fields)) return continueCreationDraft(actor,draft.id,"",undefined,undefined,draft.revision);
  return {draft:await customerDraftView(draft,fields)};
}
async function resolveDraftCustomer(draft: Draft, selection?: string) {
  const reference=customerReference(draft.values.customerRef ?? "");
  if (!reference) { delete draft.values.customerRef; return []; }
  const matches=await findAIReferenceMatches("customer","مشتری",undefined,reference);
  const found=selection ? matches.find(row=>row.id===selection) : matches.length===1 ? matches[0] : undefined;
  if (found) {
    draft.values._customerId=found.id;
    draft.values.customerRef=found.label;
  } else delete draft.values._customerId;
  return matches;
}
async function customerDraftView(draft: Draft, fields: Record<string,string>) {
  if (draft.values.customerRef && !draft.values._customerId) {
    const matches=await findAIReferenceMatches("customer","مشتری",undefined,draft.values.customerRef);
    if (matches.length>1) return draftView(draft,"کدام مشتری را انتخاب می‌کنید؟",matches.map(row=>({id:row.id,label:row.label,hint:row.reference ? `پایان شماره ${row.reference.slice(-4)}` : ""})),fields);
    if (!matches.length) return draftView(draft,"مشتری پیدا نشد. نام یا شمارهٔ دیگری وارد کنید.",undefined,fields);
  }
  return draftView(draft,!draft.values._financialError && draft.values._invalid ? `مقدار «${labels[draft.values._invalid] ?? "فیلد خواسته‌شده"}» نیاز به اصلاح دارد.` : undefined,undefined,fields);
}
export async function draftCatalog(actor: EmployeeContext, id: string | undefined, revision: string | undefined, packages: boolean) {
  assertAIAdministrator(actor);
  if (!await canAccessPermission(actor,"studio.contract.view")) throw new ApiError(403,"دسترسی مشاهدهٔ کاتالوگ قرارداد وجود ندارد.");
  const active = await loadDraft(actor);
  const draft = active?.operation === "contract_create" && active.id === id && active.revision === revision ? active : undefined;
  const rows=(await activeDraftCatalog()).filter(row=>!packages || row.kind==="package");
  const price = (value: string | null) => value===null ? "قیمت در دسترس نیست" : formatMoney(value);
  const reply = rows.length ? "گزینه‌های فعال کاتالوگ" : "گزینهٔ فعالی در این بخش وجود ندارد.";
  return { ...(draft ? {draft:draftView(draft,reply,rows.map(row=>({id:row.id,label:row.name,hint:price(row.base_price),kind:"catalog" as const})),await fieldsForDraft(draft))} : {}),
    business:{reply,source:"کاتالوگ آتلیه",asOf:new Date().toISOString(),table:{columns:["عنوان","قیمت","شرح"],total:rows.length,rows:rows.map(row=>[row.name,price(row.base_price),row.description ?? ""])}} };
}

export async function contractTypeOptions(actor: EmployeeContext, id?: string, revision?: string) {
  assertAIAdministrator(actor);
  if (!await canAccessPermission(actor,"studio.contract.view")) throw new ApiError(403,"دسترسی مشاهدهٔ انواع قرارداد وجود ندارد.");
  const active = await loadDraft(actor);
  const draft = active?.operation === "contract_create" && active.id === id && active.revision === revision ? active : undefined;
  const rows = await listProjectTypes();
  const reply = rows.length ? "نوع قرارداد را از گزینه‌های فعال انتخاب کنید." : "نوع قرارداد فعالی تعریف نشده است.";
  return { ...(draft ? {draft:draftView(draft,reply,rows.map(row=>({id:row.code,label:row.title,hint:"",kind:"contractType" as const})),await fieldsForDraft(draft))} : {}),
    business:{reply,source:"تنظیمات قرارداد",asOf:new Date().toISOString(),table:{columns:["عنوان"],total:rows.length,rows:rows.map(row=>[row.title])}} };
}

export async function suspendedContractOptions(actor: EmployeeContext) {
  await allowDraft(actor,"contract_create");
  const {rows} = await db.execute(sql`SELECT id,parameters FROM atelier_ai_actions WHERE actor_id=${actor.employeeId}::uuid
    AND operation='contract_create' AND status='conversation_suspended' AND expires_at>now() ORDER BY updated_at DESC LIMIT 10`);
  return rows.map(row => {
    const values = row.parameters as Record<string,string>;
    const hints = [values.customerRef, values.projectTypeRef, values.itemRef].filter(Boolean);
    return { id:String(row.id), label:hints.length ? hints.join(" · ") : "پیش‌قرارداد بدون مشخصات" };
  });
}

export async function startCustomerForContract(actor: EmployeeContext, id: string, revision: string) {
  const draft = await loadDraft(actor);
  if (!draft || draft.operation!=="contract_create" || draft.id!==id || draft.revision!==revision)
    throw new ApiError(409,"پیش‌نویس قرارداد در دسترس نیست.","AI_DRAFT_STALE");
  return startCreationDraft(actor,"customer_create",{_parentContract:draft.id},id,revision);
}

export async function startNaturalCustomerEdit(actor: EmployeeContext, target: string, field: string, id?: string, revision?: string) {
  await allowDraft(actor,"customer_update");
  if (!Object.hasOwn(operationSchema("customer_update")?.input ?? {},field)) throw new ApiError(422,"این فیلد در ویرایش مشتری پشتیبانی نمی‌شود.");
  const matches = await findAIReferenceMatches("customer","مشتری",undefined,target);
  if (matches.length!==1) throw new ApiError(422,matches.length ? "چند مشتری پیدا شد. نام یا شمارهٔ دقیق را بنویسید." : "مشتری پیدا نشد.");
  const {rows} = await db.execute(sql`SELECT c.name,c.phone,c.email,c.city,c.address,c.notes,c.store_name AS "storeName",c.region,c.postal_code AS "postalCode" FROM customers c
    JOIN studio_customers s ON s.customer_id=c.id WHERE s.id=${matches[0].id}::uuid`);
  const values = rows[0];
  if (!values) throw new ApiError(404,"مشتری پیدا نشد.");
  return startCreationDraft(actor,"customer_update",{_genericEdit:"yes", _targetId:matches[0].id,
    targetRef:matches[0].label, editField:field, _currentValue:typeof values[field] === "string" ? String(values[field]) : "ثبت نشده"},id,revision);
}

export async function recoverContractCustomer(actor: EmployeeContext, confirmationId: unknown, status: string) {
  if (!["verified","cancelled","failed","expired"].includes(status)) return;
  assertAIAdministrator(actor);
  assertUuidWithMessage(confirmationId);
  const attached = await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"ai-draft:" + actor.employeeId}, 0))`);
    const link = await tx.execute(sql`SELECT id, parameters->>'_parentContract' AS parent FROM atelier_ai_actions
      WHERE actor_id=${actor.employeeId}::uuid AND status='conversation_customer_pending' AND parameters->>'_confirmationId'=${confirmationId} FOR UPDATE`);
    if (!link.rows[0]) return false;
    const {id,parent} = link.rows[0];
    assertUuidWithMessage(parent);
    let patch = {};
    if (status==="verified") {
      const outcome = await tx.execute(sql`SELECT result->'customer' AS customer FROM atelier_ai_actions
        WHERE actor_id=${actor.employeeId}::uuid AND id=${confirmationId}::uuid AND operation='customer_create' AND status='succeeded'`);
      const customer = outcome.rows[0]?.customer as {id?:string;name?:string}|undefined;
      assertUuidWithMessage(customer?.id);
      if (!customer?.name) return false;
      patch = {_customerId:customer.id, customerRef:customer.name};
    }
    const updated = await tx.execute(sql`UPDATE atelier_ai_actions SET parameters=parameters || ${JSON.stringify(patch)}::jsonb,
      status=CASE WHEN EXISTS(SELECT 1 FROM atelier_ai_actions WHERE actor_id=${actor.employeeId}::uuid AND status='conversation_draft' AND expires_at>now())
        THEN 'conversation_suspended' ELSE 'conversation_draft' END, updated_at=now(),expires_at=now()+interval '30 minutes'
      WHERE id=${parent}::uuid AND actor_id=${actor.employeeId}::uuid AND operation='contract_create' AND status='conversation_suspended' RETURNING id`);
    if (!updated.rows.length) return false;
    await tx.execute(sql`UPDATE atelier_ai_actions SET status='conversation_link_completed' WHERE id=${String(id)}::uuid AND actor_id=${actor.employeeId}::uuid`);
    return true;
  });
  return attached ? activeCreationDraft(actor) : undefined;
}

async function refreshContractFinance(values: Record<string,string>) {
  if (values._financialError) delete values._invalid;
  delete values._financialError;
  delete values._pricing;
  if (!(values.itemRef || values.manualTitle && values.manualAmount)) return;
  let invalid = "itemRef";
  const summary: {label:string;value:string}[] = [];
  const add = (label:string, amount:bigint) => summary.push({label, value:formatMoney(fixedMoney(amount))});
  try {
    const {rawItems, selected, subtotal} = await readContractDraftPricing({...values,catalogIds:values._catalog});
    for (const row of selected.filter(row=>row.kind==="package")) summary.push({label:row.name,value:"۱ × " + formatMoney(row.base_price)});
    for (const item of rawItems) summary.push({label:String(item.title),value:String(item.quantity) + ' × ' + formatMoney(String(item.unitPrice))});
    add("جمع اقلام",subtotal);
    invalid = "discount";
    const discount = contractDraftDiscount(values,subtotal);
    const total = subtotal-discount;
    add("مبلغ تخفیف",discount);
    add("مبلغ نهایی قرارداد",total);
    invalid = "expectedDeposit";
    const deposit = moneyUnits(values.expectedDeposit ?? "0","بیعانه");
    if (deposit>total) throw new ApiError(422,"بیعانهٔ موردانتظار از مبلغ نهایی قرارداد بیشتر است. بیعانه را کاهش دهید یا حذف کنید.");
    add("مبلغ دریافت‌شده",BigInt(0));
    add("مانده پس از بیعانهٔ موردانتظار",total-deposit);
    invalid = "installmentCount";
    if (values.installmentCount && total-deposit < BigInt(values.installmentCount)) {
      throw new ApiError(422,'ماندهٔ پیشنهادی ' + formatMoney(fixedMoney(total-deposit)) + ' برای این تعداد قسط کافی نیست. اقساط را حذف کنید یا تعداد، بیعانه یا مبلغ قرارداد را اصلاح کنید.',"AI_DRAFT_INSTALLMENTS");
    }
  } catch(error) {
    if (!(error instanceof ApiError)) throw error;
    values._invalid=invalid;
    values._financialError=error.message;
  }
  values._pricing=JSON.stringify(summary);
}

export async function continueCreationDraft(actor: EmployeeContext, draftId: string, text: string, selectedCustomer?: string, selectedTime?: string, revision?: string, selectedCatalog?: string, interpreted?: {intent:string; fields:Record<string,string>}, selectedType?: string) {
  assertAIAdministrator(actor);
  const draft = await loadDraft(actor);
  if (!draft || draft.id !== draftId || draft.revision !== revision) {
    assertUuidWithMessage(draftId);
    const {rows}=await db.execute(sql`SELECT expires_at<=now() AS expired FROM atelier_ai_actions WHERE id=${draftId}::uuid
      AND actor_id=${actor.employeeId}::uuid AND status='conversation_draft'`);
    if (rows[0]?.expired) throw new ApiError(409,"مهلت پیش‌نویس تمام شده است. عملیات را دوباره شروع کنید.","AI_DRAFT_EXPIRED");
    throw new ApiError(409,"پیش‌نویس این گفتگو تغییر کرده است. صفحه را تازه کنید.","AI_DRAFT_STALE");
  }
  await allowDraft(actor, draft.operation);
  let fields = await fieldsForDraft(draft);
  const current = pendingField(draft, fields);
  const correctionFields = draft.operation === "contract_create" ? { ...optionalContract, ...fields } :
    draft.operation === "reservation_create" ? { duration: "مدت", personnelRef: "پرسنل", equipmentRefs: "تجهیزات", managerRefs: "مدیران", ...fields } : fields;
  const correction = text.match(/^اصلاح\s+([^:：]+)[:：]\s*(.+)$/u);
  const correctionLabel=correction?.[1].trim();
  const correctionKey = correctionLabel ? Object.keys(correctionFields).find(name => labels[name]===correctionLabel || correctionFields[name].startsWith(correctionLabel)) : undefined;
  if (correction && !correctionKey) return { draft: draftView(draft, "عنوان فیلد را بررسی کنید.", undefined,fields) };
  const clean = normalizeBusinessText(text);
  const finance = draft.operation==="contract_create" ? contractFinanceCommand(correction ? correction[2] : text,correctionKey ?? current) : {values:{},clear:[]};
  const naturalCorrection = Boolean(finance.clear.length || Object.keys(finance.values).length || /^(?:تخفیف|بیعانه)/u.test(clean) || correction || /^(?:بیعانه|تخفیف|شماره جدیدش).*باشه/u.test(clean) || /^(?:نه[،, ]|منظورم|اصلاح)|(?:بکن|بذار|عوض کن|تغییر بده)/u.test(clean) || interpreted?.intent==="correction");
  const values = { ...draft.values };
  const updates: Record<string,string> = {};
  let attempted = current;
  try {
    if (selectedTime) {
      if (draft.operation !== "reservation_create" || !(await reservationAlternatives(draft)).some(choice => choice.id === selectedTime)) throw new ApiError(409, "این زمان دیگر قابل انتخاب نیست.");
      updates.date = selectedTime;
    } else if (selectedCustomer) {
      const match = await resolveDraftCustomer(draft,selectedCustomer);
      if (!draft.values._customerId || !match.some(row=>row.id===selectedCustomer)) throw new ApiError(409,"مشتری انتخاب‌شده دیگر در دسترس نیست.");
      Object.assign(values,draft.values);
    } else if (selectedType && draft.operation==="contract_create") {
      updates.projectTypeRef = (await contractTypeSelection(selectedType)).type.title;
    } else if (selectedCatalog) {
      const item = draft.operation==="contract_create" ? (await activeDraftCatalog()).find(row=>row.id===selectedCatalog) : undefined;
      if (!item) throw new ApiError(409,"این گزینه دیگر فعال نیست.");
      updates.itemRef = item.name;
      updates._catalog = item.id;
    } else if (clean) {
      if (finance.clear.length) {
        for (const key of finance.clear) delete values[key];
        if (values._invalid && finance.clear.includes(values._invalid)) delete values._invalid;
        attempted = undefined;
      } else {
      if (interpreted && ["answer","correction","selection"].includes(interpreted.intent)) {
        for (const [field,value] of Object.entries(interpreted.fields)) if (Object.hasOwn(correctionFields,field) && clean.includes(normalizeBusinessText(value))) updates[field]=value;
      }
      if (correctionKey) {
        attempted=correctionKey;
        if (["discount","discountPercent"].includes(correctionKey) && Object.keys(finance.values).length) Object.assign(updates,finance.values);
        else updates[correctionKey]=correction![2].trim();
      } else {
        const phoneText=clean.match(/(?:\+98|0098|98|0)9(?:[() -]*\d){9}/u)?.[0];
        if (phoneText && (draft.operation==="customer_update" || draft.operation==="customer_create" && current==="mobile")) updates.mobile=phoneText;
        if (draft.operation === "contract_create") {
          const supplied={...contractInput({},text),...finance.values};
          if (supplied.discountPercent) delete supplied.discount;
          // Intent flags are set only by initial requests or explicit amounts.
          for (const [key,value] of Object.entries(supplied)) if (!key.startsWith("_")) updates[key]=value;
          const schedule=(current==="installmentDates" || naturalCorrection) && values.date && relativeInstallments(text,Number(updates.installmentCount ?? values.installmentCount),readCreationDate(values.date));
          if (schedule) updates.installmentDates=schedule;
        }
        if (["reservation_create","contract_create"].includes(draft.operation) && current!=="installmentDates" && !updates.installmentDates) {
          const scheduled=dateFields(text,values,current==="date" && Boolean(values._day));
          if (draft.operation==="contract_create") delete scheduled.duration;
          Object.assign(updates,scheduled);
          const combination=clean.match(/^(?:برای\s+)?(.+?)[،,]\s*(?=(?:امروز|فردا|پس|\d{4}))/u);
          if (combination && current==="customerRef") updates.customerRef=combination[1];
          const named=clean.match(/عنوان(?: رزرو)?\s*[:：]\s*([^،,؛]+)/u);
          if (named && draft.operation==="reservation_create") updates.title=named[1].trim();
          const pieces=clean.split(/\s+-\s+/u);
          if (pieces.length===3 && scheduled._day && draft.operation==="reservation_create") {
            updates.title=pieces[0]; updates.customerRef=pieces[1];
          }
        }
        const fieldCorrection = clean.match(/^(?:تاریخ|ساعت(?:ش)?)\s*(?:رو|را)?\s*(?:بکن|بذار)\s*(.+)$/u);
        if (fieldCorrection) Object.assign(updates,dateFields(fieldCorrection[1],values,true));
        if (draft.operation==="contract_create" && /^پکیج\s+/u.test(clean) && !/[؟?]|چی داریم|چیا داریم/u.test(clean)) updates.itemRef=clean;
        const packageCorrection=clean.match(/^(.+?)\s+(?:رو|را)\s+انتخاب کن$/u);
        if (packageCorrection && draft.operation==="contract_create") updates.itemRef=packageCorrection[1];
        const safeShort = clean.length <= 180 && !/[؟?]|^(?:آیا|چرا|چطور|چند|کدام|سلام|ممنون|لطفا بگو)|چیا|چی داریم|به من بگو|نمایش بده|ثبت کن|ایجاد کن|تغییر بده/u.test(clean);
        if (!Object.keys(updates).length && current && safeShort && !interpreted) {
          if (current==="customerRef" && values.customerRef && !values._customerId && !naturalCorrection
            && (await findAIReferenceMatches("customer","مشتری",undefined,values.customerRef)).length>1)
            return {draft:await customerDraftView(draft,fields)};
          const short=naturalCorrection ? clean.replace(/^(?:نه[،, ]+)?منظورم\s+/u,"").replace(/\s+بود$/u,"") : text.trim();
          if (current==="date" && ["reservation_create","contract_create"].includes(draft.operation)) return {draft:draftView(draft,fields.date,undefined,fields)};
          updates[current]=current==="customerRef" ? customerReference(short) : current==="title" ? short.replace(/^برای\s+/u,"") : short;
        }
      }
      if (!Object.keys(updates).length) return {draft:draftView(draft,undefined,undefined,fields)};
      }
    }
    for (const [key,value] of Object.entries(updates)) {
      if (!value || value.length > (key === "installmentDates" ? 900 : key === "itemRef" ? 600 : key.startsWith("meta:") ? 1000 : 200)) continue;
      if (values[key] && values[key]!==value && !naturalCorrection && values._invalid!==key && !["itemRef","discount","discountPercent"].includes(key) && !selectedTime && !selectedCatalog && !selectedType && !(key==="customerRef" && !values._customerId)) continue;
      attempted=key;
      if (key==="mobile" && !/^09\d{9}$/.test(normalizeIranianPhone(value))) throw new ApiError(422,"شماره همراه معتبر نیست. شماره را دوباره وارد کنید.");
      if (key==="projectTypeRef") {
        await contractTypeSelection(value);
        if (values[key]!==value) for (const field of Object.keys(values)) if (field.startsWith("meta:")) delete values[field];
      }
      if (usesGenericEditor(draft)) {
        const input = operationSchema(draft.operation)?.input ?? {};
        if (key==="editField") {
          const field=Object.entries(input).find(([,candidate])=>normalizeBusinessText(candidate.label)===normalizeBusinessText(value));
          if (!field) throw new ApiError(422,"یکی از عنوان‌های فیلد را انتخاب کنید.");
          if (values.editField!==field[0]) delete values.editValue;
          values.editField=field[0];
          continue;
        }
        if (key==="targetRef") {
          const kind=editTarget(draft.operation);
          const matches=kind ? await findAIReferenceMatches(kind,"رکورد هدف",undefined,value) : [];
          if (matches.length!==1) throw new ApiError(422,matches.length ? "چند رکورد پیدا شد. نام یا شمارهٔ دقیق را بنویسید." : "رکورد پیدا نشد. نام یا شمارهٔ دیگری بنویسید.");
          values._targetId=matches[0].id;
          values.targetRef=matches[0].label;
          continue;
        }
      }
      if (key==="itemRef" && draft.operation==="contract_create") values._catalog = updates._catalog ?? (await resolveDraftCatalog(value)).map(row=>row.id).join(",");
      if (["discount","expectedDeposit","manualAmount"].includes(key)) moneyUnits(value,labels[key]);
      if (key==="discountPercent" && (!/^\d+(?:\.\d{1,2})?$/.test(normalizeBusinessText(value)) || Number(normalizeBusinessText(value))>100)) throw new ApiError(422,"درصد تخفیف باید بین صفر و صد باشد.");
      if (key==="discount") delete values.discountPercent;
      if (key==="discountPercent") delete values.discount;
      if (key==="installmentCount") {
        const count = normalizeBusinessText(value);
        if (!/^\d{1,2}$/u.test(count) || Number(count)<1 || Number(count)>36) throw new ApiError(422,"تعداد اقساط باید بین ۱ و ۳۶ باشد.");
        const normalizedCount = String(Number(count));
        if (values.installmentCount!==normalizedCount) delete values.installmentDates;
        values.installmentCount=normalizedCount;
        continue;
      }
      if (key==="installmentDates") {
        const dates=parseInstallmentDates(value);
        if (values.installmentCount && dates.length!==Number(values.installmentCount)) throw new ApiError(422,"تعداد سررسیدها با تعداد اقساط یکسان نیست.");
      }
      if (key==="date") readCreationDate(value);
      if (key==="customerRef") delete values._customerId;
      values[key]=key==="mobile" ? normalizeIranianPhone(value) : value;
    }
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (attempted) {
      draft.values = {...draft.values, _invalid:attempted};
      const {rows}=await db.execute(sql`UPDATE atelier_ai_actions SET parameters=${JSON.stringify(draft.values)}::jsonb WHERE id=${draft.id}::uuid
        AND actor_id=${actor.employeeId}::uuid AND status='conversation_draft' AND xmin::text=${draft.revision} RETURNING xmin::text AS revision`);
      if (!rows[0]) throw new ApiError(409,"پیش‌نویس این گفتگو تغییر کرده است.","AI_DRAFT_STALE");
      draft.revision=String(rows[0].revision);
    }
    if (attempted==="itemRef" && draft.operation==="contract_create") return {draft:(await draftCatalog(actor,draft.id,draft.revision,false)).draft, reply:error.message};
    return {draft:draftView(draft,error.message,undefined,fields)};
  }
  if (attempted===values._invalid) delete values._invalid;
  if (draft.operation==="contract_create") await refreshContractFinance(values);
  draft.values=values;
  if (values.customerRef && !values._customerId) await resolveDraftCustomer(draft);
  fields = await fieldsForDraft(draft);
  const { rows } = await db.execute(sql`UPDATE atelier_ai_actions SET parameters=${JSON.stringify(draft.values)}::jsonb,
    updated_at=now(), expires_at=now() + interval '30 minutes'
    WHERE id=${draft.id}::uuid AND actor_id=${actor.employeeId}::uuid AND status='conversation_draft'
    AND expires_at > now() AND xmin::text=${draft.revision} RETURNING xmin::text AS revision`);
  if (!rows.length) throw new ApiError(409, "پیش‌نویس تغییر کرده است. آخرین وضعیت آن را دوباره بررسی کنید.");
  draft.revision=String(rows[0].revision);
  if (pendingField(draft, fields)) return { draft: await customerDraftView(draft,fields) };

  // Only one concurrent request may promote this draft to a confirmation.
  const claim = await db.execute(sql`UPDATE atelier_ai_actions SET status='conversation_preparing'
    WHERE id=${draft.id}::uuid AND actor_id=${actor.employeeId}::uuid AND status='conversation_draft'
      AND expires_at > now() AND xmin::text=${String(rows[0].revision)} RETURNING id`);
  if (!claim.rows.length) throw new ApiError(409, "پیش‌نویس هم‌زمان در حال بررسی است.");
  try {
    if (draft.operation === "contract_create" && draft.values.installmentCount &&
        draft.values.installmentDates?.split(/[،,]/).length !== Number(draft.values.installmentCount))
      throw new ApiError(422, "تعداد تاریخ‌های سررسید با تعداد اقساط یکسان نیست.");
    const inputs=Object.fromEntries(Object.entries(draft.values).filter(([key]) => !key.startsWith("meta:") && !key.startsWith("_") && key !== "installmentCount"));
    if (draft.operation==="contract_create" && draft.values._catalog) inputs.catalogIds=draft.values._catalog;
    if (draft.values._customerId) { delete inputs.customerRef; inputs.customerId=draft.values._customerId; }
    const proposal = usesGenericEditor(draft)
      ? { ...(draft.values._targetId ? {targetId:draft.values._targetId} : {}), input:{[draft.values.editField]:draft.values.editValue} }
      : draft.operation === "customer_update" ? { targetId: draft.values._customerId, input: { mobile: draft.values.mobile } }
      : { input: draft.operation === "contract_create" ? {
        ...inputs,
        metadataJson: JSON.stringify(Object.fromEntries(Object.entries(draft.values).filter(([key]) => key.startsWith("meta:")).map(([key, value]) => [key.slice(5), value]))),
      } : inputs };
    const prepared=await prepareAIOperation(actor,draft.operation,proposal);
    if (draft.values._parentContract) {
      await db.execute(sql`UPDATE atelier_ai_actions SET status='conversation_customer_pending',
        parameters=parameters || ${JSON.stringify({_confirmationId:prepared.confirmation?.confirmationId})}::jsonb
        WHERE id=${draft.id}::uuid AND actor_id=${actor.employeeId}::uuid AND status='conversation_preparing'`);
    } else {
    await db.execute(sql`DELETE FROM atelier_ai_actions WHERE id=${draft.id}::uuid AND actor_id=${actor.employeeId}::uuid AND status='conversation_preparing'`);
    }
    return { draft: null, ...prepared };
  } catch (error) {
    if (error instanceof ApiError) {
      const badField = error.code==="AI_DRAFT_INSTALLMENTS" ? "installmentDates" : error.code==="AI_DRAFT_DISCOUNT" ? (draft.values.discountPercent ? "discountPercent" : "discount")
        : error.code==="AI_DRAFT_DEPOSIT" ? "expectedDeposit"
        : error.code==="AI_CATALOG_SELECTION" ? "itemRef"
        : usesGenericEditor(draft) && [400,422].includes(error.status) ? "editValue"
        : draft.operation==="customer_update" && error.status===400 ? "mobile" : undefined;
      if (badField) {
        delete draft.values[badField];
        draft.values._invalid=badField;
        if (badField==="discountPercent") draft.values._discount="yes";
        if (badField==="itemRef") delete draft.values._catalog;
      }
    }
    const restored=await db.execute(sql`UPDATE atelier_ai_actions SET status='conversation_draft', parameters=${JSON.stringify(draft.values)}::jsonb WHERE id=${draft.id}::uuid
      AND actor_id=${actor.employeeId}::uuid AND status='conversation_preparing' RETURNING xmin::text AS revision`);
    draft.revision=String(restored.rows[0]?.revision);
    if (error instanceof AmbiguousAIReference && error.kind === "customer") {
      const choices = error.matches.map(match => ({ id: match.id, label: match.label, hint: match.reference ? `پایان شماره ${match.reference.slice(-4)}` : "" }));
      return { draft: draftView(draft, "کدام مشتری را انتخاب می‌کنید؟", choices) };
    }
    if (!(error instanceof ApiError)) throw error;
    if (["AI_RESERVATION_TIME_CONFLICT", "PERSONNEL_SCHEDULE_CONFLICT", "EQUIPMENT_ALREADY_RESERVED"].includes(error.code ?? "") && draft.operation === "reservation_create") {
      const options = await reservationAlternatives(draft);
      if (options.length) return { draft: draftView(draft, "در این زمان رزرو فعال یا تداخل منابع وجود دارد. گزینه‌های زیر در برنامهٔ رزرو و منابع تداخل ندارند.", options) };
    }
    return { draft: draftView(draft, `${error.message} مقدار تازه را وارد کنید.`, undefined,await fieldsForDraft(draft)) };
  }
}
