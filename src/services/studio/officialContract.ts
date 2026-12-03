import { eq, sql } from "drizzle-orm";
import { systemSettings } from "@/db/schema";
import { ApiError } from "@/lib/apiError";
import { fixedMoney, moneyUnits, type ContractPlan } from "@/lib/contractPaymentPlan";
import { getBusinessDateTimeParts, parseReportDateParam, toJalaliDate } from "@/lib/dateUtils";
import { asciiDigits, cleanOfficialInput, officialRange, normalizeSerial, persianDigits, recordOf, rialWords, type OfficialValues } from "@/lib/officialContract";
import type { Transaction } from "@/services/product";

export function checkedOfficialRange(config: unknown) {
  try { return officialRange(config); } catch (e) { throw new ApiError(422, (e as Error).message); }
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
  if (!chosen) throw new ApiError(409, explicit ? "این سریال قبلاً استفاده شده است." : "بازهٔ شماره‌های قرارداد رسمی تمام شده است.");
  return chosen;
}

const required = (s: OfficialValues, field: string, label: string) => {
  if (!s[field]?.trim()) throw new ApiError(422, `در اطلاعات چاپ رسمی، «${label}» را تکمیل کنید.`);
};
const jalali = (d: Date) => toJalaliDate(d);
const hm = (d: Date) => {
  const p = getBusinessDateTimeParts(d);
  return [p.hour, p.minute].map(x => String(x).padStart(2, "0")).join(":");
};
const datesame = (a: Date, b: Date) => jalali(a) === jalali(b);
function localDate(s: string | undefined, label: string) {
  const d = s && /^1[34]\d{2}[/-]\d{1,2}[/-]\d{1,2}$/.test(asciiDigits(s)) ? parseReportDateParam(s) : null;
  if (!d) throw new ApiError(422, `«${label}» را به صورت تاریخ شمسی کامل وارد کنید.`);
  return d;
}
function clock(s: string, label: string) {
  const clean = asciiDigits(s);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(clean)) throw new ApiError(422, `«${label}» را با قالب ساعت ۲۴ ساعته وارد کنید.`);
  return clean;
}
function amounts(target: OfficialValues, key: string, amount: bigint) {
  if (amount % BigInt(10)) throw new ApiError(422, "مبلغ رسمی باید معادل عدد صحیح ریال باشد.");
  const rial = amount / BigInt(10);
  target[key + "Number"] = rial.toLocaleString("fa-IR");
  target[key + "Words"] = rialWords(rial);
}
export function prepareOfficialContract(input: {
  details: unknown; config: unknown; customerName: string; customerMobile: string; customerAddress: string | null;
  contractDate: Date; programDate: Date | null; venue: string | null; amount: string; paid: string; plan: ContractPlan | null;
}) {
  const fields = checkedOfficialInput(input.details);
  const identity = recordOf(recordOf(input.config).identity);
  const snap: OfficialValues = {
    ...fields,
    studioName: typeof identity.name === "string" ? identity.name.trim() : "",
    studioManager: typeof identity.officialManager === "string" && identity.officialManager.trim() ? identity.officialManager.trim() : fields.studioManager ?? "",
    license: typeof identity.officialLicense === "string" && identity.officialLicense.trim() ? identity.officialLicense.trim() : fields.license ?? "",
    studioContact: [identity.address, identity.phone].filter(x => typeof x === "string" && x.trim()).join("، "),
    customerName: input.customerName, customerAddress: input.customerAddress ?? "", customerMobile: input.customerMobile,
    contractDate: jalali(input.contractDate), venue: input.venue ?? "",
  };
  if (typeof identity.address !== "string" || !identity.address.trim() || typeof identity.phone !== "string" || !identity.phone.trim())
    throw new ApiError(422, "آدرس و شماره تماس آتلیه را در تنظیمات ثبت کنید.");
  for (const [k, l] of Object.entries({
    studioName: "نام آتلیه", studioManager: "نام مدیر", license: "پروانه کسب", customerAddress: "آدرس طرف دوم",
    eventType: "نوع مراسم", eventEnd: "پایان مراسم", venueAddress: "آدرس محل مراسم", venuePhone: "تلفن محل مراسم",
    relativeAddress: "آدرس بستگان", overtime: "هزینه اضافه‌کاری", firstMethod: "روش پرداخت اول", secondMethod: "روش پرداخت دوم", balanceMethod: "روش پرداخت مانده",
  })) required(snap, k, l);
  if (!fields.relativeMobile && !fields.relativeLandline) throw new ApiError(422, "حداقل یک تلفن برای بستگان ثبت کنید.");
  const program = input.programDate;
  if (!program) throw new ApiError(422, "زمان مراسم مشخص نشده است.");
  const start = hm(program), end = clock(fields.eventEnd, "ساعت پایان مراسم");
  if (start >= end) throw new ApiError(422, "ساعت پایان مراسم باید بعد از ساعت شروع و در همان روز باشد.");
  Object.assign(snap, {
    eventDate: jalali(program), eventDay: new Intl.DateTimeFormat("fa-IR", { weekday: "long", timeZone: "Asia/Tehran" }).format(program),
    eventStart: persianDigits(start), eventEnd: persianDigits(end),
    eventVenue: [input.venue, fields.venueAddress, fields.venuePhone].filter(Boolean).join("، "),
  });
  const weddingRequested = ["weddingDate","weddingType","weddingStart","weddingEnd"].some(k => !!fields[k]);
  let main = program;
  if (weddingRequested) {
    main = localDate(fields.weddingDate, "تاریخ عروسی");
    required(fields, "weddingType", "نوع مراسم عروسی");
    if (clock(fields.weddingStart ?? "", "شروع عروسی") >= clock(fields.weddingEnd ?? "", "پایان عروسی"))
      throw new ApiError(422, "پایان عروسی باید بعد از شروع باشد.");
    snap.weddingDate = jalali(main);
    snap.weddingDay = new Intl.DateTimeFormat("fa-IR", {weekday:"long", timeZone:"Asia/Tehran"}).format(main);
  }
  for (const staff of [fields.photoStaff, fields.videoStaff]) if (staff && staff !== "خانم" && staff !== "آقا")
    throw new ApiError(422, "برای عکاس یا تصویربردار، «خانم» یا «آقا» انتخاب کنید.");
  if (!fields.photoStaff && !fields.videoStaff) throw new ApiError(422, "حداقل یکی از خدمات عکاسی یا تصویربرداری را مشخص کنید.");
  if (fields.photoStaff) for (const [k, l] of Object.entries({photoOrder:"نوع سفارش عکاسی",photoPrice:"مبلغ عکاسی"})) required(fields,k,l);
  if (fields.videoStaff) {
    for (const [k,l] of Object.entries({videoEvent:"موضوع تصویربرداری",cameraFormat:"فرمت ضبط",cameraCount:"تعداد دوربین",outputFormat:"فرمت خروجی",videoPrice:"مبلغ تصویربرداری"})) required(fields,k,l);
    if (!/^[1-9]\d{0,2}$/.test(asciiDigits(fields.cameraCount))) throw new ApiError(422,"تعداد دوربین باید عدد مثبت باشد.");
  }
  const total = moneyUnits(input.amount, "جمع قرارداد");
  const photo = moneyUnits(fields.photoPrice || "0", "هزینه عکاسی"), video = moneyUnits(fields.videoPrice || "0", "هزینه تصویربرداری");
  if (total === BigInt(0) || photo + video !== total || (!fields.photoStaff && photo > BigInt(0)) || (!fields.videoStaff && video > BigInt(0))) 
    throw new ApiError(422,"مجموع هزینهٔ عکاسی و تصویربرداری باید با مبلغ نهایی قرارداد برابر باشد.");
  // Fixed percentages are printed in the source form; never invent a different schedule.
  if ((total * BigInt(30)) % BigInt(1000)) throw new ApiError(422,"مبلغ قرارداد برای برنامهٔ رسمی ۳۰٪ و ۵۰٪ به ریالِ صحیح تقسیم نمی‌شود.");
  const first = total * BigInt(30) / BigInt(100), second = total / BigInt(2), balance = total - first - second;
  const secondDue = new Date(main.getTime() - 10 * 86_400_000);
  const balanceDue = localDate(fields.balanceDate,"سررسید مانده");
  if (secondDue <= input.contractDate && !datesame(secondDue,input.contractDate) || balanceDue < main && !datesame(balanceDue,main))
    throw new ApiError(422,"در فرم رسمی، سررسید دوم ده روز پیش از مراسم و مانده پس از شروع مراسم است؛ تاریخ‌ها را اصلاح کنید.");
  if (/چک|سفته/.test(fields.balanceMethod)) required(fields,"balanceReference","شمارهٔ چک یا سفته");
  const paid = moneyUnits(input.paid, "پیش‌پرداخت اول");
  if (paid && paid !== first) throw new ApiError(422,"مبلغ پیش‌پرداخت ثبت‌شده با ۳۰ درصد فرم رسمی یکی نیست.");
  if (input.plan && (moneyUnits(input.plan.expectedDeposit,"بیعانه") !== first ||
    input.plan.dueDates.length !== 2 ||
    !datesame(new Date(input.plan.dueDates[0]),secondDue) || !datesame(new Date(input.plan.dueDates[1]),balanceDue))) {
    throw new ApiError(422,"برنامه پرداخت فعلی با سررسیدهای فرم رسمی تطابق ندارد.");
  }
  for (const [key, a] of Object.entries({total,photo,video,first,second,balance,overtime:moneyUnits(fields.overtime,"اضافه‌کاری ساعتی")})) amounts(snap,key,a);
  snap.firstDate = jalali(input.contractDate);
  snap.secondDate = jalali(secondDue);
  snap.balanceDate = jalali(balanceDue);
  const schedule = [
    ...(paid ? [] : [{ title:"پیش‌پرداخت اول", amount: fixedMoney(first), dueDate:input.contractDate.toISOString() }]),
    { title:"پیش‌پرداخت دوم", amount: fixedMoney(second), dueDate:secondDue.toISOString() },
    { title:"ماندهٔ قرارداد", amount: fixedMoney(balance), dueDate:balanceDue.toISOString() },
  ];
  return { snapshot: snap, schedule };
}
