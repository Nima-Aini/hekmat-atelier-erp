import { beforeAll, afterAll, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { migrateDatabase } from "@/db/migrate";
import { employees, studioReservations } from "@/db/schema";
import { listReservations } from "@/services/studio/finalWorkflow";
import type { EmployeeContext } from "@/services/access";

const actorId = randomUUID();
const otherId = randomUUID();
const actor: EmployeeContext = { employeeId: actorId, employeeName: "مدیر صفحه‌بندی", permissions: new Set(["*"]) };
const ids: string[] = [];

beforeAll(async () => {
  await migrateDatabase();
  await db.insert(employees).values([
    { id: actorId, code: "PAGING-OWNER", name: actor.employeeName, mobile: "09000007111" },
    { id: otherId, code: "PAGING-OTHER", name: "مالک دیگر", mobile: "09000007112" },
  ]).onConflictDoNothing();
  const base = Date.parse("2038-01-01T08:00:00Z");
  const rows = Array.from({ length: 305 }, (_, index) => {
    const id = randomUUID(); ids.push(id);
    return {
      id,
      title: "رزرو صفحه‌بندی " + index,
      reservedAt: new Date(base + index * 3600000),
      ownerEmployeeId: index === 303 ? otherId : actorId,
      customerName: index === 304 ? "مشتری صفحه‌بندی جستجو" : "مشتری صفحه‌بندی " + index,
      mobile: index === 304 ? "09120000000" : "0912000" + String(index).padStart(4, "0"),
      status: "pending",
      viewerEmployeeIds: [],
      sharedPersonnelIds: [],
    };
  });
  await db.insert(studioReservations).values(rows);
});

afterAll(async () => {
  await db.delete(studioReservations).where(inArray(studioReservations.id, ids));
  await db.delete(employees).where(inArray(employees.id, [actorId, otherId]));
});

it("pages the full authorized dataset without a hidden 300-row ceiling", async () => {
  const filter = { search: "صفحه‌بندی" };
  const first = await listReservations(false, actor, { ...filter, limit: 100, offset: 0 });
  const second = await listReservations(false, actor, { ...filter, limit: 100, offset: 100 });
  const fourth = await listReservations(false, actor, { ...filter, limit: 100, offset: 300 });
  expect(first).toHaveLength(100);
  expect(second).toHaveLength(100);
  expect(fourth).toHaveLength(5);
  expect((first as typeof first & { hasMore?: boolean }).hasMore).toBe(true);
  expect((fourth as typeof fourth & { hasMore?: boolean }).hasMore).toBe(false);
  expect(new Set([...first, ...second, ...fourth].map(row => row.id)).size).toBe(205);
});

it("applies search and ownership filters before pagination", async () => {
  const found = await listReservations(false, actor, { search: "مشتری صفحه‌بندی جستجو", limit: 10 });
  expect(found.map(row => row.customerName)).toEqual(["مشتری صفحه‌بندی جستجو"]);
  const mine = await listReservations(false, actor, { scope: "mine", limit: 500 });
  expect(mine.every(row => row.ownerEmployeeId === actorId)).toBe(true);
  expect(mine.some(row => row.ownerEmployeeId === otherId)).toBe(false);
});
