import crypto from "node:crypto";
import { db } from "@/db";
import { authLoginAttempts, employees, employeeAccounts, roles } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { ApiError } from "@/lib/apiError";
import { logAuditEvent } from "@/services/audit";
import type { Transaction } from "@/services/product";
declare global {
  var __akmaDevAuthSecret: string | undefined;
}
const secret = () => {
  const value = process.env.AUTH_SECRET || process.env.AUTH_SALT;
  if (value) return value;
  if (process.env.NODE_ENV === "production") {
    throw new Error("AUTH_SECRET در محیط Production تنظیم نشده است. لطفاً متغیر محیطی AUTH_SECRET را تنظیم کنید.");
  }
  // In development, generate a random secret per process instance for safety
  if (!globalThis.__akmaDevAuthSecret) {
    globalThis.__akmaDevAuthSecret = crypto.randomBytes(32).toString("hex");
  }
  return globalThis.__akmaDevAuthSecret;
};

export function hashPassword(password: string) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const actual = crypto.scryptSync(password, salt, 64).toString("hex");
  const a = Buffer.from(actual, "hex");
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function signSession(employeeId: string, issuedAt = Date.now()) {
  const payload = Buffer.from(`${employeeId}.${issuedAt}`).toString("base64url");
  const sig = crypto.createHmac("sha256", secret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySessionDetails(token: string): { employeeId: string; issuedAt: Date } | null {
  if (token.split(".").length !== 2) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = crypto.createHmac("sha256", secret()).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const [id, ts] = Buffer.from(payload, "base64url").toString("utf8").split(".");
    if (!id || !/^[0-9a-f-]{36}$/i.test(id) || !ts || !Number.isFinite(Number(ts))) return null;
    const tokenAge = Date.now() - Number(ts);
    if (tokenAge > 12 * 60 * 60 * 1000 || tokenAge < 0) return null;
    return { employeeId: id, issuedAt: new Date(Number(ts)) };
  } catch {
    return null;
  }
}

export function verifySession(token: string): string | null {
  return verifySessionDetails(token)?.employeeId || null;
}

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_BLOCK_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 5;

export function loginAttemptKey(username: string, clientAddress: string) {
  return crypto.createHash("sha256").update(`${username.trim().toLowerCase()}\u0000${clientAddress}`).digest("hex");
}

export async function assertLoginAllowed(key: string) {
  const [row] = await db.select().from(authLoginAttempts).where(eq(authLoginAttempts.key, key)).limit(1);
  if (row?.blockedUntil && row.blockedUntil.getTime() > Date.now()) throw new ApiError(429, "تعداد تلاش‌های ورود بیش از حد مجاز است؛ کمی بعد دوباره تلاش کنید.", "LOGIN_RATE_LIMITED");
}

export async function recordLoginFailure(key: string) {
  await db.transaction(tx => recordCredentialFailure(tx, key));
}

async function recordCredentialFailure(tx: Transaction, key: string) {
  await tx.insert(authLoginAttempts).values({ key, attempts: 0 }).onConflictDoNothing();
  const [row] = await tx.select().from(authLoginAttempts).where(eq(authLoginAttempts.key, key)).for("update").limit(1);
  const now = new Date();
  const expired = !row || now.getTime() - row.windowStartedAt.getTime() >= LOGIN_WINDOW_MS;
  const attempts = expired ? 1 : row.attempts + 1;
  await tx.update(authLoginAttempts).set({ attempts, windowStartedAt: expired ? now : row!.windowStartedAt, blockedUntil: attempts >= LOGIN_MAX_ATTEMPTS ? new Date(now.getTime() + LOGIN_BLOCK_MS) : null, updatedAt: now }).where(eq(authLoginAttempts.key, key));
}

export async function changeOwnManagerPassword(token: string | undefined, input: unknown) {
  const expired = () => new ApiError(401, "نشست کاربری شما منقضی شده است. لطفاً دوباره وارد شوید.");
  const session = token && verifySessionDetails(token);
  if (!session) throw expired();
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ApiError(400, "ساختار درخواست معتبر نیست.");
  const { currentPassword, newPassword, confirmation } = input as Record<string, unknown>;
  if (typeof currentPassword !== "string" || !currentPassword || currentPassword.length > 1024 ||
      typeof newPassword !== "string" || typeof confirmation !== "string" ||
      newPassword.length > 1024 || confirmation.length > 1024) {
    throw new ApiError(422, "مقادیر رمز عبور معتبر نیستند.");
  }
  if (newPassword !== confirmation) throw new ApiError(422, "رمز عبور جدید و تکرار آن یکسان نیستند.");
  if (currentPassword === newPassword) throw new ApiError(422, "رمز عبور جدید باید با رمز عبور فعلی متفاوت باشد.");
  if ([...newPassword].length < 12 || /^\s*$/u.test(newPassword) ||
      /^([\s\S])\1+$/u.test(newPassword) || /^(?:password1234|123456789012|qwertyuiop12|abcdefghijkl|۱۲۳۴۵۶۷۸۹۰۱۲|١٢٣٤٥٦٧٨٩٠١٢)$/iu.test(newPassword.trim())) {
    throw new ApiError(422, "رمز عبور جدید با شرایط امنیتی مطابقت ندارد. دست‌کم ۱۲ نویسه وارد کنید.");
  }

  const invalidCurrent = await db.transaction(async tx => {
    const [row] = await tx.select({ account: employeeAccounts, employee: employees, roleCode: roles.code })
      .from(employeeAccounts)
      .innerJoin(employees, eq(employeeAccounts.employeeId, employees.id))
      .innerJoin(roles, eq(employeeAccounts.roleId, roles.id))
      .where(eq(employeeAccounts.employeeId, session.employeeId))
      .for("update", { of: employeeAccounts })
      .limit(1);
    if (!row || row.account.status !== "active" || row.employee.status !== "active" ||
        row.employee.offboardingStage !== "active" ||
        (row.account.sessionInvalidBefore && session.issuedAt <= row.account.sessionInvalidBefore)) throw expired();
    if (row.roleCode !== "admin") throw new ApiError(403, "تغییر رمز از این بخش فقط برای مدیر آتلیه مجاز است.");

    const key = loginAttemptKey(row.account.id, "manager-password-change");
    const [attempt] = await tx.select({ blockedUntil: authLoginAttempts.blockedUntil })
      .from(authLoginAttempts).where(eq(authLoginAttempts.key, key)).limit(1);
    if (attempt?.blockedUntil && attempt.blockedUntil.getTime() > Date.now()) {
      throw new ApiError(429, "تعداد تلاش‌های ناموفق بیش از حد مجاز است. لطفاً بعداً دوباره تلاش کنید.", "PASSWORD_CHANGE_RATE_LIMITED");
    }
    if (!verifyPassword(currentPassword, row.account.passwordHash)) {
      await recordCredentialFailure(tx, key);
      return true;
    }

    const passwordHash = hashPassword(newPassword);
    const now = new Date();
    await tx.update(employeeAccounts).set({ passwordHash, sessionInvalidBefore: now, updatedAt: now })
      .where(eq(employeeAccounts.id, row.account.id));
    await tx.delete(authLoginAttempts).where(eq(authLoginAttempts.key, key));
    await logAuditEvent("ACCOUNT_PASSWORD_CHANGED", "employee_account", row.account.id,
      { atelierId: process.env.ATELIER_WORKSPACE_ID ?? null, result: "success", invalidBefore: now.toISOString() },
      { employeeId: row.employee.id, userId: row.employee.id, userName: row.employee.name }, tx);
    return false;
  });
  if (invalidCurrent) throw new ApiError(422, "رمز عبور فعلی اشتباه است.");
}

export async function clearLoginFailures(key: string) {
  await db.delete(authLoginAttempts).where(eq(authLoginAttempts.key, key));
}

export async function ensureDefaultAdminAccount({ existingOnly = false }: { existingOnly?: boolean } = {}) {
  if (existingOnly) {
    const [active] = await db.select({ id: employeeAccounts.id }).from(employeeAccounts)
      .innerJoin(roles, eq(employeeAccounts.roleId, roles.id))
      .innerJoin(employees, eq(employeeAccounts.employeeId, employees.id))
      .where(and(eq(roles.code, "admin"), eq(employeeAccounts.status, "active"), eq(employees.status, "active"), eq(employees.offboardingStage, "active"))).limit(1);
    if (!active) throw new Error("Initialize an active manager in the bound empty atelier before starting its application.");
    return;
  }
  const production = process.env.NODE_ENV === "production";
  const allowDevBootstrap = process.env.ALLOW_DEV_ADMIN_BOOTSTRAP === "true";
  const username = process.env.INITIAL_ADMIN_USERNAME?.trim();
  const password = process.env.INITIAL_ADMIN_PASSWORD;
  const [existingAdmin] = await db.select({ id: employeeAccounts.id }).from(employeeAccounts).innerJoin(roles, eq(employeeAccounts.roleId, roles.id)).where(eq(roles.code, "admin")).limit(1);
  if (existingAdmin) return;
  if (!username || !password) {
    if (production) throw new Error("Initial administrator bootstrap requires INITIAL_ADMIN_USERNAME and INITIAL_ADMIN_PASSWORD.");
    if (!allowDevBootstrap) return;
    throw new Error("ALLOW_DEV_ADMIN_BOOTSTRAP requires explicit INITIAL_ADMIN_USERNAME and INITIAL_ADMIN_PASSWORD values.");
  }
  if (!production && !allowDevBootstrap) return;
  if (password.length < 12) throw new Error("INITIAL_ADMIN_PASSWORD must contain at least 12 characters.");
  const [existingByUsername] = await db
    .select({ id: employeeAccounts.id })
    .from(employeeAccounts)
    .where(eq(employeeAccounts.username, username))
    .limit(1);
  if (existingByUsername) throw new Error("Initial administrator username already belongs to a non-admin account.");

  let [employee] = await db
    .select()
    .from(employees)
    .where(eq(employees.code, "EMP-ADMIN-001"))
    .limit(1);

  if (employee) {
    const [existingByEmployee] = await db
      .select({ id: employeeAccounts.id })
      .from(employeeAccounts)
      .where(eq(employeeAccounts.employeeId, employee.id))
      .limit(1);
    if (existingByEmployee) throw new Error("Bootstrap administrator employee already has a non-admin account.");
  }

  if (!employee) {
    [employee] = await db
      .insert(employees)
      .values({
        code: "EMP-ADMIN-001",
        name: "مدیر سیستم",
        mobile: "09999999999",
        cooperationType: "employee",
        role: "admin",
        status: "active",
        offboardingStage: "active",
      })
      .returning();
  }

  const [role] = await db.select().from(roles).where(eq(roles.code, "admin")).limit(1);
  if (!role) throw new Error("نقش مدیر سیستم در دیتابیس وجود ندارد.");

  await db
    .insert(employeeAccounts)
    .values({
      employeeId: employee.id,
      username,
      passwordHash: hashPassword(password),
      roleId: role.id,
      status: "active",
    })
    .onConflictDoNothing();
}
