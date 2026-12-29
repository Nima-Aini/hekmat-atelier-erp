import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "../src/db";
import { migrateDatabase } from "../src/db/migrate";
import { employees, auditLogs, customers } from "../src/db/schema";
import { hasAtelierPermission } from "../src/lib/atelierPermissions";
import type { EmployeeContext } from "../src/services/access";
vi.mock("@/services/access", async importOriginal => ({ ...await importOriginal<typeof import("@/services/access")>(), requirePermission: async () => ({ ...actor, permissions: new Set([...actor.permissions, "studio.finance.create_receipt"]) }), canAccessPermission: async (actor: EmployeeContext, permission: string) => hasAtelierPermission(actor.permissions, permission) }));
vi.mock("@/services/aiProposalSchema", async importOriginal => {
  const actual = await importOriginal<typeof import("@/services/aiProposalSchema")>();
  const isMock = (name: string) => name === "test_read" || name === "test_write";
  return {
    ...actual,
    operationSchema: (name: string) => isMock(name) ? {} : actual.operationSchema(name),
    parseAIParameters: (name: string, value: unknown) => isMock(name) ? value : actual.parseAIParameters(name, value),
  };
});
import { AI_OPERATIONS, prepareAIOperation, executeAIOperation } from "../src/services/aiOperations";

const actor: EmployeeContext = { employeeId: "00000000-0000-4000-8000-000000000071", employeeName: "AI test", roleCode: "admin", permissions: new Set(["ai.use", "studio.customers.edit", "studio.customers.view"]) };
let calls = 0;
describe("authenticated AI operations", () => {
  beforeAll(async () => {
    await migrateDatabase();
    await db.insert(employees).values({ id: actor.employeeId, code: "AI-TEST", name: "AI test", mobile: "09000000071" }).onConflictDoNothing();
    AI_OPERATIONS.test_write = { label: "Test mutation", permission: "studio.customers.edit", method: "POST", load: async () => ({ POST: async () => { calls++; return Response.json({ success: true }); } }) };
    AI_OPERATIONS.test_read = { label: "Test read", permission: "studio.customers.view", method: "GET", load: async () => ({ GET: async () => Response.json({ success: true, rows: ["allowed"] }) }) };
  });
  it("allows a permitted read without mutating", async () => {
    expect(await prepareAIOperation(actor, "test_read", {})).toEqual({ result: { success: true, rows: ["allowed"] } });
    expect(calls).toBe(0);
  });
  it("binds confirmation to actor, payload and one execution; audits success", async () => {
    const admin = { ...actor, permissions: new Set(["*"]) };
    const mobile = "09000007183";
    const contact = { name: "Original synthetic customer", mobile };
    await expect(prepareAIOperation(admin, "customer_create", { input: { ...contact, phone: "invalid" } })).rejects.toMatchObject({ status: 422 });
    const prepared = await prepareAIOperation(admin, "customer_create", { input: { ...contact, phone: "۰۲۱-۱۲۳۴۵۶۷۸" } });
    expect(prepared.confirmation!.comparison).toContainEqual({ field: "شماره تماس دوم", before: null, after: "02112345678" });
    const id = prepared.confirmation!.id;
    const persisted = () => db.select().from(customers).where(eq(customers.mobile, mobile));
    expect(await persisted()).toEqual([]);
    await expect(executeAIOperation(admin, id, false)).rejects.toThrow("تأیید");
    await expect(executeAIOperation({ ...admin, employeeId: "00000000-0000-4000-8000-000000000072" }, id, true)).rejects.toMatchObject({ code: "AI_CONFIRMATION_UNAVAILABLE" });
    await executeAIOperation(admin, id, true);
    expect(await persisted()).toMatchObject([{ ...contact, phone: "02112345678" }]);
    await expect(executeAIOperation(admin, id, true)).rejects.toThrow("قبلاً");
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.entityId, id));
    expect(audits.some(row => row.action === "AI_OPERATION_SUCCEEDED")).toBe(true);
  });
  it("rejects unknown operations and privilege escalation", async () => {
    await expect(prepareAIOperation(actor, "raw_sql", {})).rejects.toThrow("مجاز");
    await expect(prepareAIOperation(actor, "expense_create", {})).rejects.toThrow("مجاز");
  });
  it("requires a deliberate phrase for higher-risk proposals without consuming the pending confirmation", async () => {
    const financeActor = { ...actor, permissions: new Set([...actor.permissions, "studio.finance.create_expense"]) };
    const prepared = await prepareAIOperation(financeActor, "expense_create", { input: { title: "Expense fixture", category: "general", paid: false, amount: 1000 } });
    const id = prepared.confirmation!.id;
    expect(prepared.confirmation!.requiredPhrase).toBe("تأیید عملیات");
    for (const phrase of [undefined, "بله"]) {
      await expect(executeAIOperation(financeActor, id, true, phrase)).rejects.toMatchObject({ code: "AI_DELIBERATE_CONFIRMATION_REQUIRED" });
    }
  });

  it("traces a valid legacy confirmation to the downstream missing account and rejects replay", async () => {
    const financeActor = { ...actor, permissions: new Set([...actor.permissions, "studio.finance.create_receipt"]) };
    const id = randomUUID();
    const input = { sourceType: "manual", title: "Legacy test receipt", amount: 1000 };
    await db.execute(sql`INSERT INTO atelier_ai_actions(id, actor_id, operation, parameters, expires_at)
      VALUES (${id}::uuid, ${actor.employeeId}::uuid, 'receipt_create', ${JSON.stringify({ input })}::jsonb, now() + interval '10 minutes')`);
    await expect(executeAIOperation(financeActor, id, true, "تأیید عملیات")).rejects.toMatchObject({
      status: 400,
      code: "AI_OPERATION_HANDLER_REJECTED",
    });
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.entityId, id));
    expect(audits.map(row => row.action)).toEqual(expect.arrayContaining(["AI_OPERATION_STARTED", "AI_OPERATION_FAILED"]));
    await expect(executeAIOperation(financeActor, id, true, "تأیید عملیات")).rejects.toMatchObject({ code: "AI_CONFIRMATION_FAILED" });
    await expect(prepareAIOperation(financeActor, "receipt_create", { input })).rejects.toMatchObject({ code: "AI_INFORMATION_REQUIRED" });
  });

  it("rejects an expired confirmation and leaves the operation untouched", async () => {
    const { confirmation } = await prepareAIOperation(actor, "test_write", {});
    const id = confirmation!.confirmationId;
    await db.execute(sql`UPDATE atelier_ai_actions SET expires_at=now() - interval '1 second' WHERE id=${id}::uuid`);
    const before = calls;
    await expect(executeAIOperation(actor, id, true)).rejects.toMatchObject({ code: "AI_CONFIRMATION_EXPIRED" });
    expect(calls).toBe(before);
  });

  it("rechecks revoked permission at execution and audits failure", async () => {
    const before = calls;
    const prepared = await prepareAIOperation(actor, "test_write", {});
    const id = prepared.confirmation!.id;
    await expect(executeAIOperation({ ...actor, permissions: new Set(["ai.use"]) }, id, true)).rejects.toThrow("مجاز");
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.entityId, id));
    expect(audits.some(row => row.action === "AI_OPERATION_FAILED")).toBe(true);
    expect(calls).toBe(before);
  });
});
