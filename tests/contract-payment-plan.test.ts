import { describe, expect, it } from "vitest";
import { fixedMoney, moneyUnits, parseContractPlan, parseInstallmentDates, splitInstallments } from "../src/lib/contractPaymentPlan";
import { startContractFields } from "../src/services/aiCreationDrafts";

describe("contract payment plans", () => {
  it("parses explicit toman scales without accepting ambiguous colloquial amounts", () => {
    expect(fixedMoney(moneyUnits("۱٫۵ میلیون تومان", "مبلغ"))).toBe("1500000.00");
    expect(() => moneyUnits("پنج تومن", "مبلغ")).toThrow();
  });
  it("reconciles all minor units and puts rounding remainder in the final installment", () => {
    const dates = parseInstallmentDates("۱۴۱۵/۰۵/۰۱، ۱۴۱۵/۰۶/۰۱، ۱۴۱۵/۰۷/۰۱");
    const plan = parseContractPlan({ expectedDeposit: "۱۰ میلیون تومان", dueDates: dates }, "27000000.00");
    expect(splitInstallments("27000000.00", plan.expectedDeposit, dates).map(row => row.amount)).toEqual(["5666666.66", "5666666.66", "5666666.68"]);
    expect(() => parseContractPlan({ expectedDeposit: "0", dueDates: dates.reverse() }, "1")).toThrow();
  });
  it("keeps supplied contract values for a multi-field Persian request", () => {
    expect(startContractFields("یه قرارداد جدید برای احمدی ثبت کن، مبلغش ۳۰ میلیون تومان باشه، ۲ میلیون تخفیف بده، ۱۰ میلیون بیعانه و سه قسط")).toMatchObject({
      customerRef: "احمدی", manualAmount: "30 میلیون تومان", discount: "2 میلیون", expectedDeposit: "10 میلیون", installmentCount: "3",
    });
  });
});
