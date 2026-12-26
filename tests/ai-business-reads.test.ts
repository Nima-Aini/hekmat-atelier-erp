import { afterEach, describe, expect, it, vi } from "vitest";
import { recognizeBusinessRead, resolveBusinessPeriod } from "../src/services/aiBusinessReads";
import { normalizeIranianPhone, readCreationDate } from "../src/services/aiCreations";

afterEach(() => vi.useRealTimers());

describe("grounded AI business requests", () => {
  it("distinguishes registered counts, complete lists, searches, and debtors", () => {
    expect(recognizeBusinessRead("چند مشتری داریم؟")).toEqual({ kind: "customer_count" });
    expect(recognizeBusinessRead("اسم مشتری‌ها رو بگو")).toEqual({ kind: "customers" });
    expect(recognizeBusinessRead("مشتری با نام احمدي را پیدا کن")).toEqual({ kind: "customers", search: "احمدی" });
    expect(recognizeBusinessRead("مشتریانی که بدهی دارند را نمایش بده")).toEqual({ kind: "debtors" });
    expect(recognizeBusinessRead("مشتری جدید ثبت کن")).toBeUndefined();
  });

  it("resolves the Persian month at the Tehran day boundary", () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-03-20T20:45:00Z"));
    expect(resolveBusinessPeriod("وضعیت مالی این ماه").start.toISOString()).toBe("2026-03-20T20:30:00.000Z");
    expect(resolveBusinessPeriod("آذر ماه ۱۴۰۵").start.toISOString()).toBe("2026-11-21T20:30:00.000Z");
    expect(() => resolveBusinessPeriod("از ۱۴۰۵/۰۹/۲۰ تا ۱۴۰۵/۰۹/۱۰")).toThrow();
  });

  it("converts Iranian mobile numbers and explicit Tehran wall times", () => {
    expect(normalizeIranianPhone("+۹۸ (۹۱۲) ۵۵۵ ۱۲۳۴")).toBe("09125551234");
    expect(readCreationDate("۱۴۰۵/۰۹/۲۰ ساعت ۴ عصر").toISOString()).toBe("2026-12-11T12:30:00.000Z");
    expect(readCreationDate("۱۴۱۵/۰۳/۲۳ ساعت ۱۷:۳۰").toISOString()).toBe("2036-06-12T14:00:00.000Z");
    expect(() => readCreationDate("۱۴۱۵/۰۳/۲۳ ساعت ۱۷:۷۰")).toThrow();
    expect(() => readCreationDate("فردا")).toThrow();
  });
});
