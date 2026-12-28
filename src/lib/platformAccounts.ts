import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { readLocalCatalog } from "./atelierLocalCatalog";
import { liveProvisionEnabled } from "./atelierLiveProvision";

export const PLATFORM_COOKIE = "hekmat_platform_session";
export const PLATFORM_SESSION_SECONDS = 20 * 60;
export { WORKSPACE_ID as PLATFORM_ID } from "./workspaceBinding";
import { WORKSPACE_ID } from "./workspaceBinding";
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Workspace = { id: string; label: string; databaseUrl: string; database: string; role: string; legacy?: true };
export type PlatformConfig = { admin: string; passwordHash: string; sessionSecret: string; workspaces: Workspace[]; ssl: boolean };
export type ManagedRole = "admin" | "atelier_personnel";
export type AccountPatch = { username?: string; status?: "active" | "inactive"; password?: string; role?: ManagedRole };

export class PlatformError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PlatformError(400, "داده‌های درخواست نامعتبر است.");
  return value as Record<string, unknown>;
};

function connection(value: unknown): { database: string; role: string } {
  if (typeof value !== "string") throw new Error("Missing database configuration.");
  const url = new URL(value);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.username || !url.password || url.search || url.hash) {
    throw new Error("Invalid dedicated database URL.");
  }
  const database = decodeURIComponent(url.pathname.slice(1));
  const role = decodeURIComponent(url.username);
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(database) || !/^[a-z][a-z0-9_]{0,62}$/.test(role)) throw new Error("Invalid database identity.");
  return { database, role };
}

export function readPlatformConfig(env: Readonly<Record<string, string | undefined>> = process.env): PlatformConfig | null {
  if (env.PLATFORM_ACCOUNTS_ENABLED !== "true") return null;
  try {
    if (env.ATELIER_WORKSPACE_ID?.trim()) throw new Error("The control plane cannot run inside a tenant instance.");
    const admin = env.PLATFORM_ADMIN_USERNAME?.trim() || "";
    const passwordHash = env.PLATFORM_ADMIN_PASSWORD_HASH || "";
    const sessionSecret = env.PLATFORM_SESSION_SECRET || "";
    const ssl = env.PLATFORM_DB_TLS !== "local-only";
    if (!admin || admin.length > 200 || !/^[0-9a-f]{32}:[0-9a-f]{128}$/.test(passwordHash) || !/^[0-9a-f]{64}$/.test(sessionSecret)
      || (env.AUTH_SECRET || env.AUTH_SALT) === sessionSecret) throw new Error("Invalid administrator configuration.");
    const live = liveProvisionEnabled(env);
    const primary = connection(env.DATABASE_URL);
    if (!ssl && env.NODE_ENV === "production" && (!live ||
        !["localhost", "127.0.0.1", "[::1]"].includes(new URL(env.DATABASE_URL!).hostname))) {
      throw new Error("Production platform PostgreSQL requires TLS unless the isolated live broker is enabled with loopback legacy PostgreSQL.");
    }
    const staticEntries: unknown = JSON.parse(env.PLATFORM_ATELIERS_JSON || "[]");
    if (!Array.isArray(staticEntries) || (live && staticEntries.length !== 0)) throw new Error("Invalid workspace registry.");
    const entries = [...staticEntries, ...readLocalCatalog(env)];
    if (entries.length > 30) throw new Error("Invalid workspace registry.");
    const databases = new Set([primary.database]), roles = new Set([primary.role]), ids = new Set<string>();
    const workspaces = entries.map((entry): Workspace => {
      const row = object(entry);
      const { id, label, databaseUrl } = row;
      if (typeof id !== "string" || !WORKSPACE_ID.test(id) || id === "legacy" || id === "platform" || typeof label !== "string" || !label.trim() || label.length > 100 || typeof databaseUrl !== "string") throw new Error("Invalid workspace.");
      const { database, role } = connection(databaseUrl);
      if (roles.has(role) || databases.has(database) || ids.has(id)) throw new Error("Duplicate or legacy database identity.");
      if (!ssl && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(databaseUrl).hostname)) throw new Error("Local non-TLS workspace connections must use loopback.");
      roles.add(role); databases.add(database); ids.add(id);
      return { id, label: label.trim(), databaseUrl, database, role };
    });
    if (env.PLATFORM_ADOPT_LEGACY === "true") {
      workspaces.unshift({ id: "legacy", label: "حکمت آتلیه", databaseUrl: env.DATABASE_URL!, ...primary, legacy: true });
    }
    return { admin, passwordHash, sessionSecret, workspaces, ssl };
  } catch {
    // Constructor errors can contain the malformed URL itself; never propagate secrets.
    throw new PlatformError(503, "تنظیمات پنل مرکزی معتبر نیست.");
  }
}

function same(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function hashWorkspacePassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return salt + ":" + scryptSync(password, salt, 64).toString("hex");
}

export function validPlatformLogin(cfg: PlatformConfig, username: string, password: string) {
  if (username.length > 200 || !password || password.length > 1024) return false;
  const [salt, stored] = cfg.passwordHash.split(":");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return same(stored, derived) && same(cfg.admin, username);
}

function signature(cfg: PlatformConfig, body: string) {
  // Changing the credential invalidates outstanding sessions even with the same signing secret.
  const credentialVersion = createHash("sha256").update(cfg.admin + "\0" + cfg.passwordHash).digest("hex");
  return createHmac("sha256", cfg.sessionSecret).update("hekmat-platform-v1:" + credentialVersion + ":" + body).digest("base64url");
}

export function issuePlatformSession(cfg: PlatformConfig, now = Date.now()) {
  const body = `${now}.${randomBytes(24).toString("base64url")}`;
  return body + "." + signature(cfg, body);
}

export function validPlatformSession(cfg: PlatformConfig, token: string | undefined, now = Date.now()) {
  if (!token || !/^\d{10,16}\.[A-Za-z0-9_-]{32}\.[A-Za-z0-9_-]{43}$/.test(token)) return false;
  const [ts, nonce, sig] = token.split(".");
  const age = now - Number(ts);
  return Number.isSafeInteger(age) && age >= 0 && age < PLATFORM_SESSION_SECONDS * 1000 && same(sig, signature(cfg, ts + "." + nonce));
}

export function parseAccountPatch(value: unknown): AccountPatch {
  const obj = object(value), patch: AccountPatch = {};
  if (!Object.keys(obj).length || Object.keys(obj).some((key) => !["username", "status", "password", "role"].includes(key))) throw new PlatformError(400, "فیلدهای ویرایش حساب معتبر نیست.");
  if ("username" in obj) {
    if (typeof obj.username !== "string" || obj.username.trim().length < 1 || obj.username.trim().length > 120 || /[:\s\x00-\x1f\x7f]/.test(obj.username.trim())) throw new PlatformError(400, "نام کاربری نامعتبر است.");
    patch.username = obj.username.trim();
  }
  if ("status" in obj) {
    if (obj.status !== "active" && obj.status !== "inactive") throw new PlatformError(400, "وضعیت حساب نامعتبر است.");
    patch.status = obj.status;
  }
  if ("role" in obj) {
    if (obj.role !== "admin" && obj.role !== "atelier_personnel") throw new PlatformError(400, "نقش حساب نامعتبر است.");
    patch.role = obj.role;
  }
  if ("password" in obj) {
    if (typeof obj.password !== "string" || obj.password.length < 12 || obj.password.length > 1024) throw new PlatformError(400, "رمز جدید باید دست‌کم ۱۲ نویسه داشته باشد.");
    patch.password = obj.password;
  }
  return patch;
}

export function parseInitialAdmin(value: unknown) {
  const obj = object(value);
  if (Object.keys(obj).some(key => !["name", "mobile", "username", "password"].includes(key))) throw new PlatformError(400, "فیلدهای حساب مدیر معتبر نیست.");
  const { name, mobile } = obj;
  if (typeof name !== "string" || !name.trim() || name.trim().length > 120 ||
      typeof mobile !== "string" || !/^09[0-9]{9}$/.test(mobile)) throw new PlatformError(400, "نام و شمارهٔ همراه مدیر معتبر نیست.");
  const { username, password } = parseAccountPatch({ username: obj.username, password: obj.password });
  if (!username || !password) throw new PlatformError(400, "نام کاربری و رمز عبور الزامی است.");
  return { name: name.trim(), mobile, username, password };
}

export function rejectCrossOrigin(req: Request) {
  const origin = req.headers.get("origin");
  let source: URL | undefined;
  try { if (origin) source = new URL(origin); } catch { /* fail closed */ }
  if (!source || !["http:", "https:"].includes(source.protocol) || (process.env.NODE_ENV === "production" && source.protocol !== "https:") ||
      source.host !== req.headers.get("host") ||
      req.headers.get("sec-fetch-site") === "cross-site") throw new PlatformError(403, "مبدأ درخواست مجاز نیست.");
}
