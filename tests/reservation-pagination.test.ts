import { beforeAll, afterAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { migrateDatabase } from "@/db/migrate";
import { employeeAccounts, employeePermissions, employees, permissions, roles, studioDailyVisits, studioPersonnel, studioReservations } from "@/db/schema";
import { listReservations } from "@/services/studio/finalWorkflow";
import type { EmployeeContext } from "@/services/access";
import { signSession } from "@/services/employeeAuth";
import { GET as getReservations } from "@/app/api/atelier/reservations/route";

const session = vi.hoisted(() => ({ value: "" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => name === "employee_session" && session.value ? { value: session.value } : undefined }),
}));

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


it("scopes conversion history and exposes the visit link only to accounts allowed to read visits", async () => {
  const title = "سابقهٔ تبدیل ساختگی محدود";
  const [reservationView, visitView] = await Promise.all([
    db.select().from(permissions).where(eq(permissions.code, "studio.reservations.view")).then(rows => rows[0]),
    db.select().from(permissions).where(eq(permissions.code, "studio.daily_visits.view")).then(rows => rows[0]),
  ]);
  const [visibleVisit, hiddenVisit] = await db.insert(studioDailyVisits).values([
    { title, visitDate: new Date(base), customerName: "آزمایشی الف", mobile: "09000007120" },
    { title, visitDate: new Date(base + hour), customerName: "آزمایشی ب", mobile: "09000007121" },
  ]).returning();
  const [visible, hidden] = await db.insert(studioReservations).values([
    { title, reservedAt: visibleVisit.visitDate, customerName: visibleVisit.customerName, mobile: visibleVisit.mobile,
      status: "converted", convertedVisitId: visibleVisit.id, ownerEmployeeId: actorId },
    { title, reservedAt: hiddenVisit.visitDate, customerName: hiddenVisit.customerName, mobile: hiddenVisit.mobile,
      status: "converted", convertedVisitId: hiddenVisit.id, ownerEmployeeId: otherId },
  ]).returning();
  ids.push(visible.id, hidden.id);
  const [role] = await db.insert(roles).values({ code: randomUUID(), name: "نقش محدود سابقهٔ رزرو" }).returning();
  await db.insert(employeeAccounts).values({ employeeId: actorId, roleId: role.id, username: randomUUID(), passwordHash: "fixture-no-password-login" });
  await db.insert(employeePermissions).values({ employeeId: actorId, permissionId: reservationView.id });
  session.value = signSession(actorId);
  try {
    const request = (status: string) => new NextRequest("http://localhost/api/atelier/reservations?" + new URLSearchParams({ status, search: title, pageSize: "1" }));
    const current = await getReservations(request(""));
    expect(await current.json()).toMatchObject({ total: 0, reservations: [] });
    const history = await getReservations(request("converted"));
    expect(history.status).toBe(200);
    expect(history.headers.get("cache-control")).toBe("private, no-store");
    const result = await history.json();
    expect(result).toMatchObject({ total: 1, hasMore: false, reservations: [{ id: visible.id, status: "converted" }] });
    expect(result.reservations[0]).not.toHaveProperty("convertedVisitId");
    await db.insert(employeePermissions).values({ employeeId: actorId, permissionId: visitView.id });
    expect(await (await getReservations(request("converted"))).json())
      .toMatchObject({ total: 1, reservations: [{ id: visible.id, convertedVisitId: visibleVisit.id }] });
  } finally {
    session.value = "";
    await db.delete(employeePermissions).where(eq(employeePermissions.employeeId, actorId));
    await db.delete(employeeAccounts).where(eq(employeeAccounts.employeeId, actorId));
    await db.delete(roles).where(eq(roles.id, role.id));
    await db.delete(studioReservations).where(inArray(studioReservations.id, [visible.id, hidden.id]));
    await db.delete(studioDailyVisits).where(inArray(studioDailyVisits.id, [visibleVisit.id, hiddenVisit.id]));
  }
});
