import { expect, it } from "vitest";
import { formatOfflineMoney, totalOfflineMoney } from "../desktop/offline-money.mjs";

it("preserves the full decimal values of signed offline money records", () => {
  expect(formatOfflineMoney("999999999999999.99")).toBe("۹۹۹٬۹۹۹٬۹۹۹٬۹۹۹٬۹۹۹٫۹۹ تومان");
  expect(formatOfflineMoney("-0.05")).toBe("−۰٫۰۵ تومان");
  expect(formatOfflineMoney("123.50")).toBe("۱۲۳٫۵ تومان");
  expect(formatOfflineMoney("124.00")).toBe("۱۲۴ تومان");
  expect(formatOfflineMoney(undefined)).toBe("—");
});

it("sums only the selected financial record class without rounding minor units", () => {
  const rows = [
    { kind: "invoice", status: "issued", balance: "999999999999999.99" },
    { kind: "invoice", status: "corrected", balance: "0.02" },
    { kind: "payment", amount: "20.10" },
    { kind: "outflow", amount: "0.03" },
  ];
  expect(totalOfflineMoney(rows, "invoice", "balance")).toBe("۱٬۰۰۰٬۰۰۰٬۰۰۰٬۰۰۰٬۰۰۰٫۰۱ تومان");
  expect(totalOfflineMoney(rows, "payment", "amount")).toBe("۲۰٫۱ تومان");
  expect(totalOfflineMoney(rows, "outflow", "amount")).toBe("۰٫۰۳ تومان");
});
