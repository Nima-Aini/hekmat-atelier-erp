import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { migrateDatabase } from "@/db/migrate";
import { customers, employees, auditLogs } from "@/db/schema";
import { phoneRange } from "@/services/studio/phoneExport";
import { POST } from "@/app/api/atelier/customers/phones/route";

const auth = vi.hoisted(() => ({ role: "secretary", id: "" }));
vi.mock("@/services/access", () => ({
  requirePermission: async () => ({ roleCode: auth.role, employeeId: auth.id, employeeName: "تست", permissions: new Set(["*"]) }),
}));

it("uses Tehran midnight and rolls back to leap Esfand across Nowruz", () => {
  const prev = phoneRange("previous","","",new Date("2025-03-20T20:30:00Z"));
  expect(prev?.start.toISOString()).toBe("2025-02-18T20:30:00.000Z");
  expect(prev?.end.toISOString()).toBe("2025-03-20T20:30:00.000Z");
  expect(phoneRange("custom","۱۴۰۳/۱۲/۳۰","۱۴۰۳/۱۲/۳۰")?.end).toEqual(prev?.end);
  expect(() => phoneRange("custom","1404/01/02","1404/01/01")).toThrow();
});

it("requires manager, rejects tenant input, scans across batches and audits only aggregates", async () => {
  await migrateDatabase();
  auth.id = randomUUID();
  const prefix = randomUUID();
  const rows = Array.from({ length: 521 }, (_,i) => ({
    id: randomUUID(), code: prefix + i, name: prefix, mobile: "0935" + String(i).padStart(7,"0"),
    createdAt: new Date(i === 520 ? "2025-03-20T20:30:00Z" : "2025-03-20T20:29:59Z"),
  }));
  const filters = { category:"without", name:prefix, phone:"۰۹۳۵" };
  const call = (body: object) => POST(new Request("https://example.invalid/api/atelier/customers/phones", {
    method:"POST", headers: { "Content-Type":"application/json" }, body:JSON.stringify(body),
  }));
  expect((await call({ action:"preview", filters })).status).toBe(403);
  auth.role = "admin";
  expect((await call({ action:"preview", filters:{ ...filters, tenant:"other" } })).status).toBe(400);
  try {
    await db.insert(employees).values({ id:auth.id, code:randomUUID(), name:"تست خروجی", mobile:"09000007892" });
    await db.insert(customers).values(rows);
    const preview = await (await call({ action:"preview", filters })).json();
    expect(preview.counts.exported).toBe(521);
    const day = { ...filters, period:"custom", from:"1404/01/01", to:"1404/01/01" };
    expect((await (await call({ action:"preview", filters:day })).json()).counts.customers).toBe(1);
    expect((await call({ action:"download", filters:day, revision:preview.revision })).status).toBe(409);
    const file = await call({ action:"download", filters, revision:preview.revision });
    expect(file.headers.get("content-disposition")).toContain("group-send.txt");
    expect(await file.text()).toBe(rows.map(r => r.mobile).reverse().join("\r\n"));
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.actorEmployeeId, auth.id));
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs[0].details)).not.toContain("0935");
  } finally {
    await db.delete(auditLogs).where(eq(auditLogs.actorEmployeeId, auth.id));
    await db.delete(customers).where(inArray(customers.id, rows.map(r => r.id)));
    await db.delete(employees).where(eq(employees.id, auth.id));
  }
}, 60000);
