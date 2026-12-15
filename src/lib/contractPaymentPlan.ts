import { ApiError } from "./apiError";
import { parseReportDateParam, toLatinDigits } from "./dateUtils";

export function moneyUnits(value: unknown, label: string): bigint {
  const clean = toLatinDigits(String(value ?? "").trim()).replace(/^یک(?=\s+(?:میلیون|هزار))/u, "1").replace(/[٬,]/g, "").replace(/٫/g, ".");
  const match = clean.match(/^(\d{1,13})(?:\.(\d{1,2}))?(?:\s+(میلیون|هزار))?(?:\s+تومان)?$/u);
  if (!match) throw new ApiError(422, `${label} را با مبلغ دقیق به تومان مشخص کنید.`);
  const result = (BigInt(match[1]) * BigInt(100) + BigInt((match[2] ?? "").padEnd(2, "0")))
    * (match[3] === "میلیون" ? BigInt(1000000) : match[3] === "هزار" ? BigInt(1000) : BigInt(1));
  if (result >= BigInt(1000000000000000)) throw new ApiError(422, `${label} از سقف مجاز بیشتر است.`);
  return result;
}

export const fixedMoney = (units: bigint) => `${units / BigInt(100)}.${String(units % BigInt(100)).padStart(2, "0")}`;
export type ContractPlan = { expectedDeposit: string; dueDates: string[] };

export function parseContractPlan(value: unknown, total: string): ContractPlan {
  if (!value || typeof value !== "object" || !("expectedDeposit" in value) || !("dueDates" in value) ||
      !Array.isArray(value.dueDates) || value.dueDates.length > 36) throw new ApiError(422, "برنامهٔ پرداخت معتبر نیست.");
  const deposit = moneyUnits(value.expectedDeposit, "بیعانهٔ موردانتظار");
  if (deposit > moneyUnits(total, "مبلغ قرارداد")) throw new ApiError(422, "بیعانهٔ موردانتظار از مبلغ قرارداد بیشتر است.");
  const dueDates = value.dueDates.map((raw: unknown) => {
    if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw)
      || Number.isNaN(new Date(raw).valueOf())) throw new ApiError(422, "سررسید قسط معتبر نیست.");
    return new Date(raw).toISOString();
  });
  if (dueDates.some((date, index) => index > 0 && date <= dueDates[index - 1])) throw new ApiError(422, "سررسیدها باید یکتا و به ترتیب باشند.");
  return { expectedDeposit: fixedMoney(deposit), dueDates };
}

export function parseInstallmentDates(value: string) {
  return value.split(/[،,]/).map(part => {
    const raw = toLatinDigits(part.trim());
    const date = /^\d{4}[/-]\d{1,2}[/-]\d{1,2}$/.test(raw) ? parseReportDateParam(raw) : null;
    if (!date) throw new ApiError(422, "تاریخ صریح هر قسط را به ترتیب وارد کنید.");
    return date.toISOString();
  });
}

export function splitInstallments(total: string, paid: string, dates: string[]) {
  if (!dates.length) return [];
  const remaining = moneyUnits(total, "جمع قرارداد") - moneyUnits(paid, "وجه دریافتی");
  const count = BigInt(dates.length);
  if (remaining < count) throw new ApiError(422, "مانده برای تعداد اقساط واردشده کافی نیست. تعداد اقساط یا بیعانه را کم کنید یا مبلغ قرارداد را بررسی کنید.", "AI_DRAFT_INSTALLMENTS");
  const base = remaining / count;
  const remainder = remaining % count;
  return dates.map((date, position) => ({
    title: `قسط ${position + 1}`,
    amount: fixedMoney(base + (position === dates.length - 1 ? remainder : BigInt(0))),
    dueDate: date,
  }));
}
