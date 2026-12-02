import { gregorianToJalali, getJalaliMonthLength, jalaliToGregorian, toLatinDigits } from "@/lib/dateUtils";

const clean = (text: string) => toLatinDigits(text).replace(/[يى]/g,"ی").replace(/ك/g,"ک").replace(/\u200c/g," ").replace(/\s+/g," ").trim();
const numbers: Record<string, number> = { یک:1, دو:2, سه:3, چهار:4, پنج:5, شش:6, هفت:7, هشت:8, نه:9, ده:10, یازده:11, دوازده:12, سیزدهم:13, چهاردهم:14, پانزدهم:15 };
const num = (value: string) => numbers[value] ?? Number(value);

export function customerReference(text: string) {
  const name = clean(text).replace(/^(?:نه[،, ]+)?(?:منظورم\s+)?(?:برای\s+)?(?:(?:مشتری|آقای|خانم|جناب)\s+)*/u, "").replace(/\s+(?:بود|هست|است)$/u,"").trim();
  return /^(?:(?:یه|یک)\s+)?مشتری$|^شماره جدید$|^شماره$|^یکی$/u.test(clean(text)) ? "" : name;
}

export function mobileRequest(text: string) {
  const normalized = clean(text);
  if (!/^شماره(?:\s+(?:تماس|موبایل|همراه))?\s/u.test(normalized) || !/تغییر بده|عوض کن|بکن|اشتباهه|اصلاح کن/u.test(normalized)) return;
  const parts = normalized.match(/^شماره(?:\s+(?:تماس|موبایل|همراه))?\s+(.+?)\s+(?:(?:و|رو|را)\s+)?(?:تغییر بده|عوض کن|بکن|اشتباهه|اصلاح کن)(?:\s+(.+))?[.!؟? ]*$/u);
  if (!parts) return;
  const name = customerReference(parts[1]);
  return { ...(name ? {customerRef:name} : {}), ...(parts[2] ? {mobile:parts[2]} : {}) };
}

export function scheduleParts(text: string, shortHour = false) {
  const value = clean(text);
  const day = value.match(/پس\s*فردا|فردا|امروز|\d{4}[/-]\d{1,2}[/-]\d{1,2}/u)?.[0]?.replace(/پس\s*فردا/u,"پس فردا");
  const clock = value.match(/(?:(?:ساعت\s+)|(?=\d{1,2}:))(\d{1,2}|[آ-ی]+)(?::(\d{2}))?(?:\s+(صبح|عصر|شب|بعد از ظهر))?(?:\s*(?:الی|تا)\s*(\d{1,2})(?::(\d{2}))?)?/u)
    ?? (shortHour ? value.match(/^(\d{1,2}|[آ-ی]+)(?::(\d{2}))?(?:\s+(صبح|عصر|شب|بعد از ظهر))?$/u) : null);
  const hour = clock ? num(clock[1]) + (clock[3] && clock[3] !== "صبح" && num(clock[1]) < 12 ? 12 : 0) : NaN;
  const minutes = Number(clock?.[2] ?? 0);
  const time = Number.isInteger(hour) && hour >= 0 && hour < 24 && minutes < 60 ? `${hour}:${String(minutes).padStart(2,"0")}` : undefined;
  const endHour = Number(clock?.[4]);
  const endMinutes = Number(clock?.[5] ?? 0);
  const duration = time && endHour < 24 && endMinutes < 60 ? (endHour-hour)*60+endMinutes-minutes : NaN;
  return { day, time, duration: duration > 0 ? String(duration) : undefined, invalidInterval: Boolean(clock?.[4] && !(duration > 0)) };
}

export function relativeInstallments(text: string, count: number, anchor: Date) {
  const s = clean(text);
  if (!/ماه|ماهانه/u.test(s) || count < 1 || count > 36) return;
  const date = gregorianToJalali(anchor);
  const wanted = s.match(/روز\s+(\d{1,2}|[آ-ی]+)/u)?.[1];
  const offset = s.match(/(دو|سه|چهار|پنج|\d+)\s+ماه\s+(?:بعد|دیگه)/u)?.[1];
  const day = wanted ? num(wanted) : date.day;
  const first = offset ? num(offset) : 1;
  if (!Number.isInteger(day) || day < 1 || day > 31 || first < 1 || first > 36) return;
  return Array.from({length:count}, (_, index) => {
    const monthIndex = date.month - 1 + first + index;
    const year = date.year + Math.floor(monthIndex/12);
    const month = monthIndex % 12 + 1;
    const actualDay = Math.min(day, getJalaliMonthLength(year, month));
    // Validate the same Tehran day that the canonical contract parser will use.
    jalaliToGregorian({year,month,day:actualDay});
    return `${year}/${String(month).padStart(2,"0")}/${String(actualDay).padStart(2,"0")}`;
  }).join("، ");
}
