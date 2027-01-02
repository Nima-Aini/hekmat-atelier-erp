import { and, desc, eq, sql } from "drizzle-orm";
import { auditLogs, studioContracts, systemSettings } from "@/db/schema";
import { ApiError } from "@/lib/apiError";
import { moneyUnits, type ContractPlan } from "@/lib/contractPaymentPlan";
import { getBusinessDateTimeParts, parseReportDateParam, toJalaliDate } from "@/lib/dateUtils";
import { asciiDigits, cleanOfficialInput, officialRange, normalizeSerial, recordOf, rialWords, officialInputs, type OfficialValues } from "@/lib/officialContract";
import type { Transaction } from "@/services/product";

export function checkedOfficialRange(config: unknown) {
  try { return officialRange(config); } catch (e) { throw new ApiError(422, (e as Error).message, "OFFICIAL_RANGE_INVALID"); }
}
export function checkedOfficialInput(input: unknown) {
  try { return cleanOfficialInput(input); } catch (e) { throw new ApiError(422, (e as Error).message); }
}
export async function lockedOfficialConfig(tx: Transaction) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('atelier-config', 0))`);
  const [settings] = await tx.select({ config: systemSettings.atelierConfig }).from(systemSettings)
    .where(eq(systemSettings.id, "main_config")).limit(1);
  return settings?.config;
}

export async function reserveOfficialSerial(tx: Transaction, contractId: string, range: NonNullable<ReturnType<typeof officialRange>>, replacement?: unknown) {
  const explicit = replacement !== undefined;
  const serial = explicit ? normalizeSerial(replacement) : null;
  if (explicit && (!serial || serial < range.start || serial > range.end))
    throw new ApiError(422, "سریال باید چهاررقمی و داخل بازهٔ تنظیمات باشد.");
  // Trailing history deliberately survives deletion and number changes.
  const result = await tx.execute<{ serial: string }>(sql`
    INSERT INTO atelier_official_serial_history (serial, contract_id)
    SELECT seq.serial, ${contractId}::uuid FROM (
      SELECT lpad(n::text, 4, '0') AS serial
      FROM generate_series(${Number(serial ?? range.start)}::int, ${Number(serial ?? range.end)}::int) AS series(n)
    ) AS seq
    WHERE NOT EXISTS (SELECT 1 FROM atelier_official_serial_history h WHERE h.serial = seq.serial)
    ORDER BY seq.serial LIMIT 1
    ON CONFLICT (serial) DO NOTHING RETURNING serial
  `);
  const chosen = result.rows[0]?.serial;
  if (!chosen) throw new ApiError(409, explicit ? "این سریال قبلاً استفاده شده است." : "بازهٔ شماره‌های قرارداد رسمی تمام شده است.", explicit ? undefined : "OFFICIAL_RANGE_EXHAUSTED");
  return chosen;
}

const weekday = new Intl.DateTimeFormat("fa-IR", { weekday: "long", timeZone: "Asia/Tehran" });
function clock(date: Date) {
  const { hour, minute } = getBusinessDateTimeParts(date);
  return [hour, minute].map(value => String(value).padStart(2, "0")).join(":");
}

export function createOfficialRevision(input: {
  serial: string;
  previousSnapshot: Record<string, unknown>;
  nextSnapshot: Record<string, unknown>;
  changedFields: string[];
  reason: string;
  previousUpdatedAt: string;
}) {
  return Object.freeze({
    schema: "atelier-official-revision-v1",
    serial: input.serial,
    previousUpdatedAt: input.previousUpdatedAt,
    changedFields: [...input.changedFields],
    reason: input.reason,
    previousSnapshot: Object.freeze({ ...input.previousSnapshot }),
    nextSnapshot: Object.freeze({ ...input.nextSnapshot }),
  });
}

export async function readVerifiedInitialReceipt(
  tx: Transaction, contract: typeof studioContracts.$inferSelect, paidAmount: string,
) {
  const contractId = contract.id;
  const [approval] = await tx.select({ details: auditLogs.details }).from(auditLogs)
    .where(and(eq(auditLogs.entityType, "studio_contract"), eq(auditLogs.entityId, contractId),
      eq(auditLogs.action, "ATELIER_CONTRACT_APPROVED"))).orderBy(desc(auditLogs.createdAt), desc(auditLogs.id)).limit(1);
  const approvalDetails = recordOf(approval?.details);
  let initialReceipt = "0.00";
  if (approvalDetails.invoiceId === contract.invoiceId && typeof approvalDetails.postedDeposit === "string") {
    initialReceipt = approvalDetails.postedDeposit;
  } else {
    const [amendment] = await tx.select({ id: auditLogs.id }).from(auditLogs)
      .where(and(eq(auditLogs.entityType, "studio_contract"), eq(auditLogs.entityId, contractId),
        eq(auditLogs.action, "ATELIER_CONTRACT_AMENDED"))).limit(1);
    if (!amendment) initialReceipt = contract.depositAmount;
  }
  if (moneyUnits(initialReceipt, "پیش‌پرداخت اول") > moneyUnits(paidAmount, "دریافت ثبت‌شده")) {
    initialReceipt = "0.00";
  }
  return initialReceipt;
}

const paymentScheduleWarning = "برنامه پرداخت این قرارداد با شرایط پیش‌چاپ‌شده قالب رسمی متفاوت است.";

function writeOfficialAmount(snapshot: OfficialValues, warnings: string[], key: string, units: bigint, label: string) {
  if (units % BigInt(10)) {
    warnings.push(`«${label}» به ریالِ صحیح تبدیل نمی‌شود و خالی می‌ماند.`);
    return;
  }
  const rial = units / BigInt(10);
  snapshot[key + "Number"] = rial.toLocaleString("fa-IR");
  snapshot[key + "Words"] = rialWords(rial);
}

export function updateOfficialFinancialSnapshot(previous: OfficialValues, input: {
  amount: string; paid: string; plan: ContractPlan | null; mainEvent: Date | null;
  installments: { amount: string; dueDate: string | Date }[];
}) {
  const snapshot = { ...previous };
  for (const prefix of ["total", "first", "second", "balance"]) {
    delete snapshot[prefix + "Number"];
    delete snapshot[prefix + "Words"];
  }
  delete snapshot.secondDate;
  delete snapshot.balanceDate;
  const priorWarnings = typeof previous.printWarnings === "string" ? previous.printWarnings : "";
  const warnings = priorWarnings.split("\n").filter(value =>
    value && value !== paymentScheduleWarning && !value.startsWith("«جمع قرارداد» به ریالِ صحیح تبدیل نمی‌شود"));
  const writeAmount = (key: string, units: bigint, label: string) => writeOfficialAmount(snapshot, warnings, key, units, label);
  const total = moneyUnits(input.amount, "جمع قرارداد");
  writeAmount("total", total, "جمع قرارداد");
  const mainEvent = input.mainEvent;
  const [second, balance] = input.installments;
  const first = moneyUnits(input.paid, "پیش‌پرداخت اول");
  if (total > BigInt(0) && first * BigInt(100) === total * BigInt(30) && first % BigInt(10) === BigInt(0) &&
    mainEvent && input.plan && moneyUnits(input.plan.expectedDeposit, "بیعانه") === first &&
    input.installments.length === 2 && second && balance) {
    const secondAmount = moneyUnits(second.amount, "پیش‌پرداخت دوم");
    const balanceAmount = moneyUnits(balance.amount, "مانده قرارداد");
    const secondDue = toJalaliDate(new Date(second.dueDate));
    const balanceDue = toJalaliDate(new Date(balance.dueDate));
    const prescribedDate = toJalaliDate(new Date(mainEvent.getTime() - 10 * 86_400_000));
    if (secondAmount * BigInt(2) === total && secondAmount % BigInt(10) === BigInt(0) && balanceAmount % BigInt(10) === BigInt(0) &&
      balanceAmount === total - first - secondAmount && secondDue === prescribedDate &&
      secondDue >= snapshot.contractDate && balanceDue >= toJalaliDate(mainEvent)) {
      writeAmount("first", first, "پیش‌پرداخت اول");
      writeAmount("second", secondAmount, "پیش‌پرداخت دوم");
      writeAmount("balance", balanceAmount, "مانده قرارداد");
      snapshot.secondDate = secondDue;
      snapshot.balanceDate = balanceDue;
    }
  }
  if (!snapshot.firstNumber) warnings.push(paymentScheduleWarning);
  if (warnings.length) snapshot.printWarnings = warnings.join("\n");
  else delete snapshot.printWarnings;
  return snapshot;
}

export function prepareOfficialContract(input: {
  details: unknown; config: unknown; customerName: string; customerMobile: string; customerAddress: string | null;
  contractDate: Date; programDate: Date | null; venue: string | null; amount: string; paid: string; plan: ContractPlan | null;
  installments: { amount: string; dueDate: string | Date }[];
}) {
  const fields = recordOf(input.details);
  const identity = recordOf(recordOf(input.config).identity);
  const value = (key: string) => typeof fields[key] === "string" ? (fields[key] as string).trim() : "";
  const setting = (key: string) => typeof identity[key] === "string" ? (identity[key] as string).trim() : "";
  const warnings: string[] = [];
  const snapshot: OfficialValues = {
    templateVersion: "fardis-v1",
    studioName: setting("name"),
    studioManager: setting("officialManager") || value("studioManager"),
    license: setting("officialLicense") || value("license"),
    studioContact: [setting("address"), setting("phone")].filter(Boolean).join("، "),
    customerName: input.customerName, customerAddress: input.customerAddress ?? "",
    customerMobile: input.customerMobile, contractDate: toJalaliDate(input.contractDate),
    eventVenue: [input.venue, value("venueAddress"), value("venuePhone")].filter(Boolean).join("، "),
  };
  if (["name", "address", "phone", "officialManager"].some(key => !setting(key))) {
    warnings.push("بخشی از مشخصات آتلیه در تنظیمات تکمیل نشده است.");
  }
  for (const key of ["eventType", "weddingType", "relativeAddress", "relativeLandline", "relativeMobile",
    "photoOrder", "photoDetails", "videoEvent", "cameraFormat", "outputFormat", "extras", "deliveryDetails"]) {
    if (value(key)) snapshot[key] = value(key);
  }
  if (input.programDate) {
    snapshot.eventDate = toJalaliDate(input.programDate);
    snapshot.eventDay = weekday.format(input.programDate);
    snapshot.eventStart = clock(input.programDate);
  }
  const optionalLabel = (key: string) => officialInputs.find(([name]) => name === key)?.[1] ?? key;
  for (const key of ["eventEnd", "weddingStart", "weddingEnd"]) {
    const time = asciiDigits(value(key));
    if (/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) snapshot[key] = time;
    else if (time) warnings.push(`«${optionalLabel(key)}» معتبر نیست و خالی می‌ماند.`);
  }
  if (snapshot.eventEnd && snapshot.eventStart && snapshot.eventEnd < snapshot.eventStart) {
    warnings.push("پایان مراسم در روز بعد است.");
  }
  if (snapshot.weddingEnd && snapshot.weddingStart && snapshot.weddingEnd < snapshot.weddingStart) {
    warnings.push("پایان عروسی در روز بعد است.");
  }
  const weddingText = asciiDigits(value("weddingDate"));
  const wedding = /^1[34]\d{2}[/-]\d{1,2}[/-]\d{1,2}$/.test(weddingText) ? parseReportDateParam(weddingText) : null;
  if (wedding) {
    snapshot.weddingDate = toJalaliDate(wedding);
    snapshot.weddingDay = weekday.format(wedding);
  } else if (weddingText) warnings.push("«تاریخ عروسی» معتبر نیست و خالی می‌ماند.");
  const deliveryText = asciiDigits(value("deliveryDate"));
  const delivery = /^1[34]\d{2}[/-]\d{1,2}[/-]\d{1,2}$/.test(deliveryText) ? parseReportDateParam(deliveryText) : null;
  if (delivery) snapshot.deliveryDate = toJalaliDate(delivery);
  else if (deliveryText) warnings.push("«تاریخ تعهد تحویل» معتبر نیست و خالی می‌ماند.");

  for (const key of ["photoStaff", "videoStaff", "cameraCount"]) {
    const valueForSlot = asciiDigits(value(key));
    const valid = key === "cameraCount" ? /^[1-9]\d{0,2}$/.test(valueForSlot) : ["خانم", "آقا"].includes(valueForSlot);
    if (valid) snapshot[key] = valueForSlot;
    else if (valueForSlot) warnings.push(`«${optionalLabel(key)}» معتبر نیست و خالی می‌ماند.`);
  }

  for (const [key, field] of [["photo", "photoPrice"], ["video", "videoPrice"], ["overtime", "overtime"]]) {
    const raw = value(field);
    if (!raw) continue;
    const label = optionalLabel(field);
    try {
      writeOfficialAmount(snapshot, warnings, key, moneyUnits(raw, label), label);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      warnings.push(error.message);
    }
  }

  if (warnings.length) snapshot.printWarnings = warnings.join("\n");
  return updateOfficialFinancialSnapshot(snapshot, { ...input, mainEvent: wedding ?? input.programDate });
}
