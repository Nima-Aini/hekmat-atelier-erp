import { beforeAll, afterAll, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { migrateDatabase } from "@/db/migrate";
import { employees, studioPersonnel, studioReservations } from "@/db/schema";
import { listReservations } from "@/services/studio/finalWorkflow";
import type { EmployeeContext } from "@/services/access";

const actorId = randomUUID();
const otherId = randomUUID();
const actor: EmployeeContext = { employeeId: actorId, employeeName: "مدیر صفحه‌بندی", permissions: new Set(["*"]) };
const limitedActor: EmployeeContext = { ...actor, permissions: new Set(["studio.reservations.view"]) };
const ids: string[] = [];
const personnelId = randomUUID();
const base = Date.parse("2038-01-01T08:00:00Z");
const hour = 3600000;

beforeAll(async () => {
  await migrateDatabase();
  await db.insert(employees).values([
    { id: actorId, code: "PAGING-OWNER", name: actor.employeeName, mobile: "09000007111" },
    { id: otherId, code: "PAGING-OTHER", name: "مالک دیگر", mobile: "09000007112" },
  ]).onConflictDoNothing();
  await db.insert(studioPersonnel).values({
    id: personnelId, employeeId: actorId, fullName: "پرسنل صفحه‌بندی", mobile: "09000007113", primaryRole: "photographer",
  });
  const rows = Array.from({ length: 1005 }, (_, index) => {
    const id = randomUUID(); ids.push(id);
    return {
      id,
      title: "رزرو صفحه‌بندی " + index,
      reservedAt: new Date(base + index * hour),
      ownerEmployeeId: [303, 1000, 1001].includes(index) ? otherId : actorId,
      customerName: index === 304 ? "مشتری صفحه‌بندی جستجو" : "مشتری صفحه‌بندی " + index,
      mobile: index === 304 ? "09900072304" : "0912000" + String(index).padStart(4, "0"),
      status: "pending",
      assignedPersonnelId: index === 1000 ? personnelId : null,
      viewerEmployeeIds: [],
      sharedPersonnelIds: index === 1001 ? [personnelId] : [],
    };
  });
  await db.insert(studioReservations).values(rows);
});

afterAll(async () => {
  await db.delete(studioReservations).where(inArray(studioReservations.id, ids));
  await db.delete(studioPersonnel).where(eq(studioPersonnel.id, personnelId));
  await db.delete(employees).where(inArray(employees.id, [actorId, otherId]));
});

it("pages the full authorized dataset without a hidden 300-row ceiling", async () => {
  const filter = { search: "صفحه‌بندی" };
  const seen: string[] = [];
  for (let offset = 0; offset <= 1000; offset += 200) {
    const page = await listReservations(false, actor, { ...filter, limit: 200, offset });
    expect(page.total).toBe(1005);
    expect(page.hasMore).toBe(offset < 1000);
    seen.push(...page.map(row => row.id));
  }
  expect(seen).toEqual(ids);
  const empty = await listReservations(false, actor, { ...filter, limit: 200, offset: 1200 });
  expect(empty).toHaveLength(0);
  expect(empty.total).toBe(1005);
  expect(empty.hasMore).toBe(false);
});

it("counts only visible reservations and applies date, assignment and normalized phone filters", async () => {
  const filter = { search: "صفحه‌بندی", status: "pending" };
  const limited = await listReservations(false, limitedActor, { ...filter, limit: 1 });
  expect(limited.total).toBe(1004);
  const owner = await listReservations(false, limitedActor, { ...filter, ownerEmployeeId: otherId });
  expect(owner.total).toBe(2);
  expect(owner.map(row => row.id)).toEqual([ids[1000], ids[1001]]);
  const shared = await listReservations(false, limitedActor, {
    ...filter, scope: "shared", personnelId, from: new Date(base + 1001 * hour), to: new Date(base + 1002 * hour),
  });
  expect(shared.total).toBe(1);
  expect(shared.map(row => row.id)).toEqual([ids[1001]]);
  for (const search of ["09900072304", "۰۹۹۰۰۰۷۲۳۰۴", "٠٩٩٠٠٠٧٢٣٠٤"]) {
    const match = await listReservations(false, limitedActor, { search });
    expect(match.total).toBe(1);
    expect(match.map(row => row.id)).toEqual([ids[304]]);
  }
});

it("reports beyond 10000 rows without losing or repeating equal-time reservations", async () => {
  const search = "رزرو گزارش حجیم";
  const rows = Array.from({ length: 10002 }, (_, index) => ({
    id: randomUUID(), title: search, customerName: "آزمایشی",
    reservedAt: sql`timestamp '2039-01-01 08:00:00.123456'`,
    mobile: "09000007119", ownerEmployeeId: index === 0 ? otherId : actorId,
  }));
  for (let offset = 0; offset < rows.length; offset += 500) {
    await db.insert(studioReservations).values(rows.slice(offset, offset + 500));
    ids.push(...rows.slice(offset, offset + 500).map(row => row.id));
  }
  const report = await listReservations(true, limitedActor, { search });
  expect(report.total).toBe(10001);
  expect(report.map(row => row.id)).toEqual(rows.slice(1).map(row => row.id).sort());
}, 30000);

it("applies search and ownership filters before pagination", async () => {
  const found = await listReservations(false, actor, { search: "مشتری صفحه‌بندی جستجو", limit: 10 });
  expect(found.map(row => row.customerName)).toEqual(["مشتری صفحه‌بندی جستجو"]);
  const mine = await listReservations(false, actor, { scope: "mine", limit: 500 });
  expect(mine.every(row => row.ownerEmployeeId === actorId)).toBe(true);
  expect(mine.some(row => row.ownerEmployeeId === otherId)).toBe(false);
});
