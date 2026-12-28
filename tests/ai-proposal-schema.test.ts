import { describe, expect, it } from "vitest";
import { aiDetailSchema, parseAIDetail, parseAIIntent, parseAIParameters, operationSchema } from "@/services/aiProposalSchema";
import { AI_OPERATIONS } from "@/services/aiOperations";

describe("Gemini action contract", () => {
  it("accepts conversation with no operation and an explicit clarification", () => {
    expect(parseAIIntent('{"operation":"none","reply":"سلام"}', []).operation).toBe("none");
    expect(parseAIDetail('{"reply":"نام مشتری چیست؟","parameters":null}', "customer_update").parameters).toBeNull();
  });
  it.each([
    ['{"reply":"تغییر","parameters":{"targetRef":"مشتری تست","input":[{"name":"نام جدید"}]}}', "object_expected"],
    ['{"reply":"تغییر","parameters":{"targetRef":"مشتری تست","input":"{\\"name\\":\\"نام جدید\\"}"}}', "object_expected"],
    ['{"reply":"تغییر","parameters":{"targetRef":"مشتری تست","input":null}}', "object_expected"],
    ['{"reply":"تغییر","parameters":{"targetRef":"مشتری تست","input":{"name":null}}}', "text_expected"],
    ['{"reply":"تغییر","parameters":{"targetId":"11111111-1111-4111-8111-111111111111","input":{"name":"نام جدید"}}}', "extra_field"],
    ['{"reply":"تغییر","parameters":{"input":{"name":"نام جدید"}}}', "required_field"],
    ['{"reply":"تغییر","parameters":{"targetRef":"مشتری تست","input":{"unknown":"data"}}}', "extra_field"],
    ['{broken', "invalid_json"],
  ])("fails closed for malformed output", (raw, reason) => {
    expect(() => parseAIDetail(raw, "customer_update")).toThrow(expect.objectContaining({ reason }));
  });
  it("accepts actual editable values and emits the matching schema", () => {
    const reply = '{"reply":"پیش‌نمایش","parameters":{"targetRef":"مشتری تست","input":{"name":"نام جدید","phone":null}}}';
    const parsed = parseAIDetail(reply, "customer_update").parameters;
    expect(parsed).toEqual({ targetRef: "مشتری تست", input: { name: "نام جدید", phone: null } });
    expect(parseAIParameters("customer_update", parsed)).toEqual(parsed);
    expect(JSON.stringify(aiDetailSchema("customer_update"))).not.toContain("targetId");
    expect(JSON.stringify(aiDetailSchema("customer_update"))).toContain("additionalProperties");
  });
  it("permits approval without deposit fields and still requires editable values for updates", () => {
    const targetRef = "CTR-123";
    expect(parseAIParameters("contract_approve", { targetRef })).toEqual({ targetRef, input: {} });
    expect(parseAIDetail(JSON.stringify({ reply: "تأیید پیش‌قرارداد", parameters: { targetRef } }), "contract_approve").parameters)
      .toEqual({ targetRef, input: {} });
    expect(() => parseAIParameters("contract_update", { targetRef })).toThrow(expect.objectContaining({ reason: "required_field" }));
  });
  it("requires separately resolved finance identifiers and rejects unknown actions", () => {
    expect(() => parseAIParameters("receipt_create", { input: { sourceType: "manual", amount: 50, title: "دریافت" } })).toThrow(expect.objectContaining({ reason: "required_field", label: "نام یا کد حساب مالی" }));
    expect(() => parseAIIntent('{"reply":"عملیات","operation":"raw_sql"}', ["customer_update"])).toThrow(expect.objectContaining({ reason: "unsupported_operation" }));
    expect(Object.entries(AI_OPERATIONS).filter(([name, op]) => op.method === "GET" && !operationSchema(name))).toHaveLength(0);
  });
});
