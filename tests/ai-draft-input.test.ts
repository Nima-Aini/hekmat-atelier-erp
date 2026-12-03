import { contractFinanceCommand, customerFieldRequest } from "@/services/aiDraftInput";
import { describe, expect, it } from "vitest";
import { customerReference, mobileRequest, relativeInstallments, scheduleParts } from "@/services/aiDraftInput";
import { jalaliToGregorian, nextTehranBusinessWeek, formatDateRangeJalali } from "@/lib/dateUtils";

describe("Persian conversational draft values", () => {
  it.each(["شماره عمادی و تغییر بده","شماره عمادی رو عوض کن","شماره آقای عمادی را تغییر بده","شماره عمادی اشتباهه"])("extracts a surname from %s", text => {
    expect(mobileRequest(text)).toEqual({customerRef:"عمادی"});
  });
  it("recognizes unspecified customers without treating the placeholder as a record", () => {
    expect(mobileRequest("شماره تماس یک مشتری رو تغییر بده.")).toEqual({});
    expect(customerReference("نه، منظورم عمادی بود")).toBe("عمادی");
  });
  it("preserves time, recognizes a short hour, and validates intervals", () => {
    expect(scheduleParts("فردا ساعت ۱۷:۳۰")).toMatchObject({day:"فردا",time:"17:30"});
    expect(scheduleParts("۱۵",true)).toMatchObject({time:"15:00"});
    expect(scheduleParts("ساعت پنج عصر")).toMatchObject({time:"17:00"});
    expect(scheduleParts("فردا ساعت ۱۵ الی ۱۶")).toMatchObject({time:"15:00",duration:"60"});
    expect(scheduleParts("فردا ساعت ۱۸ الی ۱۵").invalidInterval).toBe(true);
  });
  it("resolves monthly installments in Jalali, including month-end and year rollover", () => {
    const anchor=jalaliToGregorian({year:1404,month:11,day:30});
    expect(relativeInstallments("هر ماه همین روز",3,anchor)).toBe("1404/12/29، 1405/01/30، 1405/02/30");
    expect(relativeInstallments("هر ماه روز پانزدهم",2,anchor)).toBe("1404/12/15، 1405/01/15");
  });
  it("calculates Saturday through Friday and renders a single same-day date", () => {
    expect(nextTehranBusinessWeek(new Date("2026-12-02T09:00:00Z"))).toEqual({start:new Date("2026-12-04T20:30:00Z"),end:new Date("2026-12-11T20:29:59.999Z")});
    const day = new Date("2026-12-02T09:00:00Z");
    expect(formatDateRangeJalali(day,day)).not.toContain("تا");
  });
});

describe("contract finance dialogue", () => {
  it.each(["۱۰ درصد","10%","ده درصد","تخفیف ۱۰ درصد","۱۰ درصد تخفیف بده"])("parses %s as a percentage", text => {
    expect(contractFinanceCommand(text,"discount").values).toEqual({discountPercent:"10"});
  });
  it("switches to fixed money and removes only explicitly named finance fields", () => {
    expect(contractFinanceCommand("یک میلیون تومان","discountPercent").values).toEqual({discount:"یک میلیون تومان"});
    expect(contractFinanceCommand("تخفیف و وردار").clear).toEqual(["discount","discountPercent","_discount"]);
    expect(contractFinanceCommand("بیعانه نمیخواد").clear).toEqual(["expectedDeposit","_deposit"]);
    expect(contractFinanceCommand("نقدی باشه").clear).toEqual(["installmentCount","installmentDates"]);
    expect(contractFinanceCommand("سه قسط رو دو قسط کن").values).toEqual({installmentCount:"2"});
  });
  it("retains the named customer and selected city field", () => {
    expect(customerFieldRequest("شهر محل سکونت عمادی رو تغییر بده")).toEqual({field:"city",target:"عمادی"});
  });
});
