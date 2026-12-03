import { officialRange, recordOf, persianDigits } from "./officialContract";

export type OfficialPage = 1 | 2;
export type OfficialReadiness = {
  installed: boolean;
  pages: { one: boolean; two: boolean };
  range: { start: string; end: string } | null;
  available: number | null;
  missingIdentity: string[];
  problems: string[];
  ready: boolean;
};

export function describeOfficialReadiness(config: unknown, pages: OfficialReadiness["pages"], available: number | null): OfficialReadiness {
  const identity = recordOf(recordOf(config).identity);
  const missingIdentity = Object.entries({ name: "نام آتلیه", address: "آدرس", phone: "تلفن", officialManager: "نام مدیر", officialLicense: "شماره پروانه کسب" })
    .filter(([key]) => typeof identity[key] !== "string" || !identity[key].trim())
    .map(([,label]) => label);
  const problems: string[] = [];
  if (!pages.one) problems.push("صفحهٔ اول قالب هنوز تأیید نشده است.");
  if (!pages.two) problems.push("صفحهٔ دوم قالب هنوز تأیید نشده است.");
  let range: OfficialReadiness["range"] = null;
  try { range = officialRange(config); } catch { problems.push("بازهٔ شماره‌گذاری معتبر نیست."); }
  if (!range && !problems.includes("بازهٔ شماره‌گذاری معتبر نیست.")) problems.push("بازهٔ چهاررقمی را در تنظیمات ذخیره کنید.");
  if (range && available === 0) problems.push("شماره‌های بازهٔ ذخیره‌شده تمام شده‌اند.");
  if (missingIdentity.length) problems.push(`مشخصات آتلیه را کامل و ذخیره کنید: ${missingIdentity.join("، ")}.`);
  return { installed: pages.one && pages.two, pages, range, available, missingIdentity, problems, ready: problems.length === 0 };
}

export async function readOfficialResponse(response: Response) {
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.success) {
    if (response.status === 413) throw new Error("حجم این عکس برای سرور زیاد است. همان فایل اصلی JPEG را انتخاب کنید.");
    if (response.status === 401) throw new Error("نشست ورود منقضی شده. دوباره با حساب مدیر وارد شوید.");
    if (response.status === 403) throw new Error("نصب قالب و بررسی آماده‌بودن چاپ به دسترسی مدیر نیاز دارد.");
    throw new Error(data?.error || `سرور پاسخ معتبر نداد (خطای ${persianDigits(String(response.status))}). دوباره تلاش کنید.`);
  }
  return data;
}
