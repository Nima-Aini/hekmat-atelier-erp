export const recordOf = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const asciiDigits = (text: string) => text.replace(/[۰-۹٠-٩]/g, c => String(c.charCodeAt(0) & 15));
export const persianDigits = (text: string) => asciiDigits(text).replace(/[0-9]/g, c => "۰۱۲۳۴۵۶۷۸۹"[Number(c)]);
export function normalizeSerial(value: unknown): string | null {
  const clean = typeof value === "string" ? asciiDigits(value.trim()) : "";
  return /^\d{4}$/.test(clean) ? clean : null;
}
export function officialRange(config: unknown) {
  const settings = recordOf(recordOf(config).contract);
  const a = String(settings.officialStart ?? "").trim(), b = String(settings.officialEnd ?? "").trim();
  if (!a && !b) return null;
  const start = normalizeSerial(a), end = normalizeSerial(b);
  if (!start || !end || start > end) throw new Error("شروع و پایان بازهٔ رسمی باید چهاررقمی و به ترتیب باشند.");
  return { start, end };
}
export const officialInputs = [
  ["studioManager", "نام مدیر آتلیه"], ["license", "شماره پروانه کسب"],
  ["eventType", "نوع مراسم"], ["eventEnd", "ساعت پایان مراسم"],
  ["weddingDate", "تاریخ عروسی (شمسی)"], ["weddingType", "نوع مراسم عروسی"], ["weddingStart", "شروع عروسی"], ["weddingEnd", "پایان عروسی"],
  ["venueAddress", "آدرس محل مراسم"], ["venuePhone", "تلفن محل مراسم"], ["relativeAddress", "آدرس یکی از بستگان"], ["relativeLandline", "تلفن ثابت بستگان"], ["relativeMobile", "تلفن همراه بستگان"],
  ["photoStaff", "عکاس (خانم / آقا)"], ["photoOrder", "نوع سفارش عکاسی"], ["photoDetails", "توضیحات تکمیلی عکاسی"], ["photoPrice", "سهم عکاسی از مبلغ نهایی (تومان)"],
  ["videoStaff", "تصویربردار (خانم / آقا)"], ["videoEvent", "موضوع تصویربرداری"], ["cameraFormat", "فرمت ضبط"], ["cameraCount", "تعداد دوربین"], ["outputFormat", "فرمت خروجی"], ["extras", "تجهیزات اضافی"], ["videoPrice", "سهم تصویربرداری از مبلغ نهایی (تومان)"],
  ["overtime", "اضافه‌کاری ساعتی (تومان)"], 
  ["deliveryDate", "تاریخ تعهد تحویل"], ["deliveryDetails", "توضیحات تحویل"], 
] as const;
export const officialPresentationFields = [
  ["customerAddress", "آدرس مشتری"], ["studioContact", "تماس و نشانی آتلیه"],
  ["eventType", "نوع مراسم"], ["eventVenue", "محل مراسم"],
  ["relativeAddress", "آدرس بستگان"], ["relativeLandline", "تلفن ثابت بستگان"], ["relativeMobile", "تلفن همراه بستگان"],
  ["photoOrder", "نوع سفارش عکاسی"], ["photoDetails", "توضیحات عکاسی"],
  ["videoEvent", "موضوع تصویربرداری"], ["cameraFormat", "فرمت ضبط"], ["outputFormat", "فرمت خروجی"],
  ["extras", "تجهیزات اضافی"], ["deliveryDetails", "توضیحات تحویل"],
] as const;
export type OfficialValues = Record<string, string>;
export const issuedContractStatuses = ["signed", "in_progress", "completed"] as const;
export function isIssuedContractStatus(value: string) {
  return issuedContractStatuses.some(status => status === value);
}
export function cleanOfficialInput(value: unknown): OfficialValues {
  const source = recordOf(value), clean: OfficialValues = {};
  for (const [k, label] of officialInputs) {
    if (source[k] === undefined || source[k] === null) continue;
    if (typeof source[k] !== "string") throw new Error(`${label}: مقدار متنی معتبر نیست.`);
    const value = source[k].trim();
    if (value.length > 4000) throw new Error(`${label}: حداکثر ۴۰۰۰ نویسه وارد کنید.`);
    if (value) clean[k] = value;
  }
  return clean;
}
const one = ["","یک","دو","سه","چهار","پنج","شش","هفت","هشت","نه","ده","یازده","دوازده","سیزده","چهارده","پانزده","شانزده","هفده","هجده","نوزده"];
const ten = ["","","بیست","سی","چهل","پنجاه","شصت","هفتاد","هشتاد","نود"];
const hundred = ["","صد","دویست","سیصد","چهارصد","پانصد","ششصد","هفتصد","هشتصد","نهصد"];
const scale = ["", "هزار", "میلیون", "میلیارد", "تریلیون"];
export function rialWords(value: bigint): string {
  if (value === BigInt(0)) return "صفر";
  if (value < BigInt(0) || value >= BigInt(1000) ** BigInt(scale.length)) throw new Error("مبلغ ریالی خارج از محدوده است.");
  const parts: string[] = [];
  for (let i = 0; value; value /= BigInt(1000), i += 1) {
    const n = Number(value % BigInt(1000));
    if (!n) continue;
    const rem = n % 100;
    const segment = [hundred[Math.floor(n / 100)], ...(rem < 20 ? [one[rem]] : [ten[Math.floor(rem / 10)], one[rem % 10]])].filter(Boolean).join(" و ");
    parts.unshift([segment, scale[i]].filter(Boolean).join(" "));
  }
  return parts.join(" و ");
}
