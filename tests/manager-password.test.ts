import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { migrateDatabase } from "@/db/migrate";
import { auditLogs, authLoginAttempts, employeeAccounts, employees, roles } from "@/db/schema";
import { hashPassword, loginAttemptKey, signSession, verifyPassword } from "@/services/employeeAuth";
import * as audit from "@/services/audit";
import { POST as login } from "@/app/api/auth/employee-login/route";
import { POST as logout } from "@/app/api/auth/employee-logout/route";
import { GET as me } from "@/app/api/auth/employee-me/route";
import { POST as change } from "@/app/api/auth/manager-password/route";

const original = "واژه ساختگی ۱۲۳ test";
const replacement = " عبارت جدید ۴۵۶ test ";
const subsequent = "عبارت آزمایشی بعدی ۷۸۹";
const host = "localhost";
const form = { currentPassword: original, newPassword: replacement, confirmation: replacement };
const fixtures: Array<typeof employeeAccounts.$inferSelect> = [];

function request(path: string, data?: unknown, cookie?: string, origin = `http://${host}`) {
  const headers = { host, origin, ...(cookie ? { cookie } : {}), "content-type": "application/json" };
  return new NextRequest(`http://${host}/api/auth/${path}`, {
    headers, method: data === undefined ? "GET" : "POST", body: data === undefined ? undefined : JSON.stringify(data),
  });
}

async function account(code: string) {
  const [role] = await db.select().from(roles).where(eq(roles.code, code));
  const username = randomUUID();
  const [employee] = await db.insert(employees).values({ code: username, name: "کاربر ساختگی", mobile: username }).returning();
  const [row] = await db.insert(employeeAccounts).values({
    employeeId: employee.id, username, roleId: role.id, passwordHash: hashPassword(original),
  }).returning();
  fixtures.push(row);
  return row;
}

async function session(username: string, password = original) {
  const response = await login(request("employee-login", { username, password }));
  expect(response.status).toBe(200);
  return response.headers.get("set-cookie")!.split(";")[0];
}

beforeAll(migrateDatabase, 60_000);
afterEach(async () => {
  if (!fixtures.length) return;
  const employeeIds = fixtures.map(row => row.employeeId);
  const attemptKeys = fixtures.flatMap(row => [
    loginAttemptKey(row.id, "manager-password-change"),
    loginAttemptKey(row.username, "unknown"),
  ]);
  await db.transaction(async tx => {
    await tx.delete(auditLogs).where(inArray(auditLogs.actorEmployeeId, employeeIds));
    await tx.delete(authLoginAttempts).where(inArray(authLoginAttempts.key, attemptKeys));
    // The test database is shared across files in PostgreSQL CI; account rows cascade with their fixture employees.
    await tx.delete(employees).where(inArray(employees.id, employeeIds));
  });
  fixtures.length = 0;
});

it("changes only the authenticated manager credential and invalidates all of their old sessions", async () => {
  const manager = await account("admin");
  const other = await account("admin");
  const first = await session(manager.username);
  const second = await session(manager.username);
  const unrelated = await session(other.username);
  const response = await change(request("manager-password", { ...form, employeeId: other.employeeId }, first));
  expect(response.status).toBe(200);
  expect(response.headers.get("set-cookie")).toMatch(/^employee_session=;/);
  expect((await me(request("employee-me", undefined, first))).status).toBe(401);
  expect((await me(request("employee-me", undefined, second))).status).toBe(401);
  expect((await me(request("employee-me", undefined, unrelated))).status).toBe(200);
  expect((await login(request("employee-login", { username: manager.username, password: original }))).status).toBe(401);
  const fresh = await session(manager.username, replacement);
  await logout(request("employee-logout", {}, first));
  expect((await me(request("employee-me", undefined, fresh))).status).toBe(200);
  const [event] = await db.select().from(auditLogs).where(eq(auditLogs.entityId, manager.id))
    .then(rows => rows.filter(row => row.action === "ACCOUNT_PASSWORD_CHANGED"));
  expect(event.actorEmployeeId).toBe(manager.employeeId);
  expect(event.details).toMatchObject({ result: "success" });
  const logged = JSON.stringify(event);
  for (const sensitive of [original, replacement, manager.passwordHash, first]) expect(logged).not.toContain(sensitive);
  const [stored] = await db.select().from(employeeAccounts).where(eq(employeeAccounts.id, manager.id));
  expect(stored.passwordHash).not.toBe(replacement);
  expect(verifyPassword(replacement, stored.passwordHash)).toBe(true);
});

it("rejects cross-origin, oversized, unauthenticated, limited-role and invalid requests", async () => {
  const manager = await account("admin");
  const limited = await account("sales");
  const cookie = await session(manager.username);
  const limitedCookie = await session(limited.username);
  expect((await change(request("manager-password", form))).status).toBe(401);
  const expiredCookie = `employee_session=${signSession(manager.employeeId, Date.now() - 13 * 60 * 60 * 1000)}`;
  expect((await change(request("manager-password", form, expiredCookie))).status).toBe(401);
  expect((await change(request("manager-password", form, cookie, "https://example.invalid"))).status).toBe(403);
  expect((await change(request("manager-password", { ...form, extra: "x".repeat(25 * 1024) }, cookie))).status).toBe(413);
  expect((await change(request("manager-password", form, limitedCookie))).status).toBe(403);
  for (const variant of [
    { ...form, currentPassword: "" },
    { ...form, newPassword: "", confirmation: "" },
    { ...form, newPassword: "x".repeat(1025), confirmation: "x".repeat(1025) },
    { ...form, confirmation: original },
    { ...form, newPassword: original, confirmation: original },
    { ...form, newPassword: "123456789012", confirmation: "123456789012" },
  ]) expect((await change(request("manager-password", variant, cookie))).status).toBe(422);
  for (let i = 0; i < 5; i++) {
    expect((await change(request("manager-password", { ...form, currentPassword: "نادرست" }, cookie))).status).toBe(422);
  }
  expect((await change(request("manager-password", form, cookie))).status).toBe(429);
  expect((await me(request("employee-me", undefined, cookie))).status).toBe(200);
  await session(manager.username);
});

it("serializes concurrent changes so only one authenticated update can succeed", async () => {
  const manager = await account("admin");
  const cookie = await session(manager.username);
  const responses = await Promise.all([
    change(request("manager-password", form, cookie)),
    change(request("manager-password", { ...form, newPassword: subsequent, confirmation: subsequent }, cookie)),
  ]);
  expect(responses.map(response => response.status).sort()).toEqual([200, 401]);
  await session(manager.username, responses[0].status === 200 ? replacement : subsequent);
});

it("rolls back both the credential and session revocation when the audit write fails", async () => {
  const manager = await account("admin");
  const cookie = await session(manager.username);
  const failure = vi.spyOn(audit, "logAuditEvent").mockRejectedValueOnce(new Error("synthetic transaction failure"));
  try {
    const response = await change(request("manager-password", form, cookie));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("synthetic transaction failure");
  } finally {
    failure.mockRestore();
  }
  const [stored] = await db.select().from(employeeAccounts).where(eq(employeeAccounts.id, manager.id));
  expect(stored.passwordHash).toBe(manager.passwordHash);
  expect(stored.sessionInvalidBefore).toBeNull();
  expect((await me(request("employee-me", undefined, cookie))).status).toBe(200);
  await session(manager.username);
});
