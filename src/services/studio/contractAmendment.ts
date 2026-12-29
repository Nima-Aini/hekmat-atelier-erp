import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { invoices, payments, studioContracts } from "@/db/schema";
import { ApiError, assertUuid } from "@/lib/apiError";
import { fixedMoney, moneyUnits } from "@/lib/contractPaymentPlan";
import type { EmployeeContext } from "@/services/access";

type AmendmentPrice = {
  items: { quantity: string; unitPrice: string }[];
  discountAmount: string;
  expectedDeposit: string;
};

function units(value: string) {
  if (typeof value !== "string" || !/^\d{1,13}(?:\.\d{1,2})?$/.test(value)) {
    throw new ApiError(422, "مبلغ یا تعداد را با حداکثر دو رقم اعشار وارد کنید.");
  }
  return moneyUnits(value, "مبلغ اصلاحیه");
}

// The agreement is separate from completed receipts. Never create a receipt from an agreed deposit.
export function amendmentAmounts(previous: string, receipts: string[], proposal: AmendmentPrice) {
  if (!Array.isArray(proposal.items) || !proposal.items.length || proposal.items.length > 50)
    throw new ApiError(422, "تعداد ردیف‌های اصلاحیه معتبر نیست.");
  const zero = BigInt(0), hundred = BigInt(100);
  const subtotal = proposal.items.reduce((sum, item) => {
    const quantity = units(item?.quantity);
    const product = quantity * units(item?.unitPrice);
    if (!quantity || quantity > BigInt(1000000) || product % hundred !== zero)
      throw new ApiError(422, "تعداد یا دقت مبلغ ردیف معتبر نیست.");
    return sum + product / hundred;
  }, zero);
  const discount = units(proposal.discountAmount);
  const total = subtotal - discount;
  if (subtotal >= BigInt("1000000000000000") || total < zero || units(proposal.expectedDeposit) > total)
    throw new ApiError(422, "جمع، تخفیف یا بیعانهٔ توافقی معتبر نیست.");
  const received = receipts.reduce((sum, amount) => sum + units(amount), zero);
  const delta = total - units(previous);
  return {
    previous: fixedMoney(units(previous)), subtotal: fixedMoney(subtotal), total: fixedMoney(total),
    difference: delta < zero ? "-" + fixedMoney(-delta) : fixedMoney(delta),
    expectedDeposit: fixedMoney(units(proposal.expectedDeposit)), received: fixedMoney(received),
    outstanding: fixedMoney(total > received ? total - received : zero),
    credit: fixedMoney(received > total ? received - total : zero),
  };
}

export async function previewAmendmentAmounts(actor: EmployeeContext, id: string, proposal: AmendmentPrice) {
  if (!actor.permissions.has("*")) throw new ApiError(403, "دسترسی اصلاح قرارداد وجود ندارد.");
  assertUuid(id);
  return db.transaction(async tx => {
    const [row] = await tx.select({ contract: studioContracts, invoice: invoices }).from(studioContracts)
      .innerJoin(invoices, eq(invoices.id, studioContracts.invoiceId))
      .where(eq(studioContracts.id, id)).limit(1);
    if (!row || !["signed", "in_progress", "completed"].includes(row.contract.status) || row.invoice.status !== "issued")
      throw new ApiError(409, "قرارداد تأییدشده با فاکتور فعال یافت نشد.");
    const posted = await tx.select({ amount: payments.amount, kind: payments.paymentType }).from(payments)
      .where(and(eq(payments.invoiceId, row.invoice.id), eq(payments.status, "completed")));
    const preview = amendmentAmounts(row.contract.totalAmount, posted.map(p => p.amount), proposal);
    if (posted.some(p => p.kind !== "customer_receipt")
      || units(row.invoice.grandTotal) !== units(preview.previous)
      || units(row.invoice.paidAmount) !== units(preview.received)
      || units(row.invoice.balanceDue) + units(preview.received) !== units(preview.previous))
      throw new ApiError(409, "فاکتور و دریافت‌ها پیش از اصلاح باید تطبیق داده شوند.");
    return { ...preview, invoiceId: row.invoice.id, revision: row.contract.updatedAt.toISOString() };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
