import { parseReportDateParam, toLatinDigits } from "./dateUtils";
import { recordOf } from "./officialContract";

export const customerFieldTypes = {
  text: "متن کوتاه", textarea: "متن بلند", number: "عدد", tel: "تلفن",
  date: "تاریخ", time: "ساعت", select: "فهرست انتخاب", boolean: "بله یا خیر",
};
export type CustomerFieldType = keyof typeof customerFieldTypes;
export type ContractCustomerField = {
  key: string; label: string; type: CustomerFieldType | "email";
  visible: boolean; required: boolean; print: boolean; options: string[];
};
export const financialCustomerField = (key: string) => key === "creditLimit" || key === "paymentTermsDays";
export const isCustomCustomerField = (key: string) => /^customer_[a-f0-9]{32}$/.test(key);
const builtIn: [string, string, ContractCustomerField["type"], string[]?][] = [
  ["phone", "شماره تماس دوم", "tel"], ["email", "ایمیل", "email"], ["storeName", "نام مجموعه", "text"],
  ["city", "شهر", "text"], ["region", "منطقه", "text"], ["postalCode", "کد پستی", "text"],
  ["address", "آدرس", "text"], ["latitude", "عرض جغرافیایی", "text"], ["longitude", "طول جغرافیایی", "text"],
  ["groomName", "نام داماد", "text"], ["brideName", "نام عروس", "text"], ["socialMedia", "شبکه اجتماعی", "text"],
  ["referrer", "منبع آشنایی", "text"],
  ["contactPersonRole", "نقش مخاطب", "select", ["groom", "bride", "father", "mother", "manager", "self", "other"]],
  ["anniversaryDate", "تاریخ مناسبت", "date"], ["vipLevel", "سطح مشتری", "select", ["standard", "gold", "platinum", "vip"]],
  ["socialConsent", "رضایت انتشار تصاویر", "boolean"], ["paymentTermsDays", "مهلت پرداخت (روز)", "number"],
  ["creditLimit", "سقف اعتبار (تومان)", "number"], ["specialPreferences", "ترجیحات ویژه", "textarea"],
  ["customerNotes", "یادداشت مشتری", "textarea"], ["studioNotes", "یادداشت آتلیه", "textarea"],
];
export const customerOptionLabels: Record<string, string> = {
  groom: "داماد", bride: "عروس", father: "پدر", mother: "مادر", manager: "مدیر", self: "خود مشتری", other: "سایر",
  standard: "استاندارد", gold: "طلایی", platinum: "پلاتینیوم", vip: "ویژه",
};
const defaults: ContractCustomerField[] = builtIn.map(([key, label, type, options = []]) => ({
  key, label, type, options, visible: key === "phone", required: false, print: false,
}));

export function normalizeContractCustomerFields(value: unknown): ContractCustomerField[] {
  const fresh = () => defaults.map(field => ({ ...field, options: [...field.options] }));
  if (value === undefined) return fresh();
  if (!Array.isArray(value) || value.length > 60) throw new Error("فهرست فیلدهای اطلاعات مشتری نامعتبر است.");
  const seen = new Set<string>();
  const entries = value.map((raw): ContractCustomerField => {
    const field = recordOf(raw);
    const key = typeof field.key === "string" ? field.key : "";
    const base = defaults.find(row => row.key === key);
    if ((!base && !isCustomCustomerField(key)) || seen.has(key)) throw new Error("شناسهٔ فیلد اطلاعات مشتری معتبر و یکتا نیست.");
    seen.add(key);
    const label = typeof field.label === "string" ? field.label.trim() : "";
    if (!label || label.length > 80) throw new Error("عنوان فیلد باید بین ۱ تا ۸۰ نویسه باشد.");
    const type = base?.type ?? field.type;
    if (typeof type !== "string" || (!base && !Object.hasOwn(customerFieldTypes, type))) throw new Error("نوع فیلد اطلاعات مشتری معتبر نیست.");
    let options = [...(base?.options ?? [])];
    const visible = field.visible === undefined ? base?.visible ?? true : field.visible === true;
    if (!base && type === "select") {
      options = Array.isArray(field.options) ? [...new Set(field.options.map(option => typeof option === "string" ? option.trim() : "").filter(Boolean))] : [];
      if ((visible && !options.length) || options.length > 30 || options.some(option => option.length > 80)) {
        throw new Error(`گزینه‌های «${label}» معتبر نیستند.`);
      }
    }
    return { key, label, type: type as ContractCustomerField["type"], options, visible, required: visible && field.required === true, print: key === "address" && visible && field.print !== false };
  });
  // Only the exact old shipped layout is upgraded on read. Keep reordered,
  // renamed, explicitly configured and custom fields intact.
  const legacy = entries.length === defaults.length && entries.every((field, index) => {
    const base = defaults[index];
    return field.key === base.key && field.label === (base.key === "phone" ? "تلفن دوم" : base.label)
      && field.visible && !field.required && field.print === (base.key === "address");
  });
  if (legacy) return fresh();
  const merged = [...entries, ...fresh().filter(field => !seen.has(field.key))];
  if (merged.length > 60) throw new Error("تعداد فیلدهای مشتری بیش از حد مجاز است.");
  return merged;
}
export const contractCustomerFields = (config: unknown) =>
  normalizeContractCustomerFields(recordOf(recordOf(config).contract).customerFields);

export function normalizeCustomCustomerValue(field: ContractCustomerField, raw: unknown): string | boolean | null {
  if (raw === null || raw === "") return null;
  if (field.type === "boolean" && typeof raw === "boolean") return raw;
  if (typeof raw !== "string") throw new Error(`«${field.label}» معتبر نیست.`);
  const value = raw.trim();
  if (!value) return null;
  const ascii = toLatinDigits(value);
  let normalized = value;
  let valid = value.length <= (field.type === "textarea" ? 2000 : 240);
  if (field.type === "number") {
    normalized = ascii.replace(/[٬,]/g, "").replace("٫", ".");
    valid &&= /^-?\d{1,15}(?:\.\d{1,6})?$/.test(normalized);
  }
  if (field.type === "tel") {
    normalized = ascii.replace(/[()\s-]/g, "");
    valid &&= /^\+?\d{7,15}$/.test(normalized);
  }
  if (field.type === "time") {
    normalized = ascii;
    valid &&= /^([01]\d|2[0-3]):[0-5]\d$/.test(normalized);
  }
  if (field.type === "date") {
    valid &&= /^1[34]\d{2}\/\d{2}\/\d{2}$/.test(ascii) && !!parseReportDateParam(ascii);
    normalized = ascii;
  }
  if (field.type === "select") valid &&= field.options.includes(value);
  if (field.type === "boolean" || !valid) throw new Error(`«${field.label}» معتبر نیست.`);
  return normalized;
}
