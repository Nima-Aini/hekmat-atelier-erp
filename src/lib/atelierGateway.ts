import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { WORKSPACE_ID } from "./workspaceBinding";

export const EMPLOYEE_COOKIE = "employee_session";
export const CENTRAL_COOKIE = "hekmat_platform_session";
export const HTTPS_ROUTE_COOKIE = "__Host-hekmat_atelier_route";
export const LOCAL_ROUTE_COOKIE = "hekmat_atelier_route_dev";
export const TENANT_SESSION_SECONDS = 12 * 60 * 60;
export const EMPLOYEE_LOGIN_PATH = "/api/auth/employee-login";
export const EMPLOYEE_LOGOUT_PATH = "/api/auth/employee-logout";
export const MANAGER_PASSWORD_PATH = "/api/auth/manager-password";
const SESSION_VALUE = /^[A-Za-z0-9._~-]{1,2048}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

export type GatewayConfig = {
  origin: URL;
  listenPort: number;
  legacyPort: number;
  platformPort: number;
  tenants: Readonly<Record<string, number>>;
  sealingKey: Buffer;
  generations?: Readonly<Record<string, string>>;
  tenantBackups?: boolean;
};

type Env = Readonly<Record<string, string | undefined>>;

function integerPort(value: unknown) {
  const port = typeof value === "number" ? value : typeof value === "string" && /^[0-9]{4,5}$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65_535) throw new Error("Gateway port is invalid.");
  return port;
}

export function readGatewayConfig(env: Env = process.env): GatewayConfig | null {
  if (env.ATELIER_GATEWAY_ENABLED !== "true") return null;
  try {
    if (env.ATELIER_GATEWAY_LEGACY_NAMESPACE_CHECKED !== "true") throw new Error("Legacy namespace preflight is required.");
    const origin = new URL(env.ATELIER_GATEWAY_PUBLIC_ORIGIN || "");
    if (origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash ||
        !(origin.protocol === "https:" || (origin.protocol === "http:" && origin.hostname === "127.0.0.1" &&
          env.ATELIER_GATEWAY_LOOPBACK_PREVIEW === "true"))) throw new Error("Origin is not trusted.");
    const listenPort = integerPort(env.ATELIER_GATEWAY_PORT);
    if (origin.protocol === "http:" && Number(origin.port) !== listenPort) throw new Error("Local preview origin must use the listen port.");
    const legacyPort = integerPort(env.ATELIER_GATEWAY_LEGACY_PORT);
    const platformPort = env.ATELIER_GATEWAY_PLATFORM_PORT ? integerPort(env.ATELIER_GATEWAY_PLATFORM_PORT) : legacyPort;
    if (listenPort === legacyPort || listenPort === platformPort) throw new Error("Gateway cannot proxy to itself.");
    const key = env.ATELIER_GATEWAY_SEALING_KEY || "";
    if (!/^[0-9a-f]{64}$/.test(key) || key === env.AUTH_SECRET || key === env.AUTH_SALT || key === env.PLATFORM_SESSION_SECRET)
      throw new Error("An independent 32-byte sealing key is required.");
    const entries: unknown = JSON.parse(env.ATELIER_GATEWAY_TENANT_PORTS || "null");
    if (!Array.isArray(entries) || entries.length > 30) throw new Error("Malformed tenant route table.");
    const byId: Record<string, number> = Object.create(null);
    const usedPorts = new Set([listenPort, legacyPort, platformPort]);
    for (const entry of entries) {
      if (!entry || typeof entry !== "object" || Object.keys(entry).length !== 2 ||
          typeof entry.id !== "string" || !WORKSPACE_ID.test(entry.id) || Object.hasOwn(byId, entry.id)) throw new Error("Invalid workspace route.");
      const port = integerPort(entry.port);
      if (usedPorts.has(port)) throw new Error("Workspace ports must be unique.");
      usedPorts.add(port);
      byId[entry.id] = port;
    }
    return { origin, listenPort, legacyPort, platformPort, tenants: Object.freeze(byId), sealingKey: Buffer.from(key, "hex") };
  } catch {
    // Invalid values may contain credentials. Never throw input values.
    throw new Error("Invalid or unverified atelier gateway configuration.");
  }
}

export function tenantPort(cfg: GatewayConfig, id: string) {
  return Object.hasOwn(cfg.tenants, id) ? cfg.tenants[id] : undefined;
}

export function isReservedGatewayUsername(username: string) {
  return username.includes(":");
}

export function routeLoginName(cfg: GatewayConfig, username: string) {
  if (!username || username.length > 241 || /[\x00-\x1f\x7f]/.test(username)) return null;
  const separator = username.indexOf(":");
  if (separator < 0) return username.length <= 200 ? { username, tenant: null, port: cfg.legacyPort } : null;
  const id = username.slice(0, separator), local = username.slice(separator + 1);
  if (!WORKSPACE_ID.test(id) || !local || local.length > 200 || local.trim() !== local) return null;
  const port = tenantPort(cfg, id);
  return port === undefined ? null : { username: local, tenant: id, port };
}

export function routeCookieName(cfg: GatewayConfig) {
  return cfg.origin.protocol === "https:" ? HTTPS_ROUTE_COOKIE : LOCAL_ROUTE_COOKIE;
}

type WorkspaceSession = { tenant: string; port: number; employeeCookie: string; exp: number; generation?: string };
const aad = (cfg: GatewayConfig) => Buffer.from("hekmat-atelier-route/v1\0" + cfg.origin.origin);

export function sealGatewaySession(cfg: GatewayConfig, tenant: string, employeeCookie: string, now = Date.now()) {
  const port = tenantPort(cfg, tenant);
  if (!port || !SESSION_VALUE.test(employeeCookie)) throw new Error("Invalid workspace session.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", cfg.sealingKey, iv);
  cipher.setAAD(aad(cfg));
  const body: WorkspaceSession = { tenant, port, employeeCookie, generation: cfg.generations?.[tenant], exp: now + TENANT_SESSION_SECONDS * 1000 };
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(body)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
}

export function unsealGatewaySession(cfg: GatewayConfig, ticket: string, now = Date.now()): WorkspaceSession | null {
  if (ticket.length < 39 || ticket.length > 3500 || !BASE64URL.test(ticket)) return null;
  const bytes = Buffer.from(ticket, "base64url");
  if (bytes.length <= 28 || bytes.toString("base64url") !== ticket) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", cfg.sealingKey, bytes.subarray(0, 12));
    decipher.setAAD(aad(cfg));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const data: unknown = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
    if (!data || typeof data !== "object") return null;
    const { tenant, port, employeeCookie, exp, generation } = data as Partial<WorkspaceSession>;
    if (typeof tenant !== "string" || typeof port !== "number" || tenantPort(cfg, tenant) !== port || cfg.generations?.[tenant] !== generation ||
        typeof employeeCookie !== "string" || !SESSION_VALUE.test(employeeCookie) ||
        typeof exp !== "number" || !Number.isSafeInteger(exp) || exp <= now || exp > now + TENANT_SESSION_SECONDS * 1000) return null;
    return { tenant, port, employeeCookie, exp };
  } catch { return null; }
}

export function gatewayRouteCookie(cfg: GatewayConfig, value: string, maxAge = TENANT_SESSION_SECONDS) {
  return `${routeCookieName(cfg)}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${cfg.origin.protocol === "https:" ? "; Secure" : ""}`;
}

export function clearGatewayLegacyCookie(cfg: GatewayConfig) {
  return `${EMPLOYEE_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${cfg.origin.protocol === "https:" ? "; Secure" : ""}`;
}

export function employeeValueFromSetCookie(cookies: string[]) {
  const entries = cookies.filter((line) => setCookieName(line) === EMPLOYEE_COOKIE);
  if (entries.length !== 1) return null;
  const value = entries[0].slice(EMPLOYEE_COOKIE.length + 1).split(";", 1)[0].trim();
  return SESSION_VALUE.test(value) ? value : null;
}

export function setCookieName(value: string) {
  return value.split("=", 1)[0].trim().toLowerCase();
}

export function inputCookies(header: string | undefined) {
  const cookies = new Map<string, string>();
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const equals = part.indexOf("=");
    if (equals < 1) continue;
    const name = part.slice(0, equals).trim();
    const value = part.slice(equals + 1).trim();
    const canonical = name.toLowerCase();
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name) || !/^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*$/.test(value) ||
        cookies.has(canonical)) return null;
    cookies.set(canonical, value);
  }
  return cookies;
}

export function canonicalTarget(raw: string | undefined) {
  if (!raw || raw.length > 8192 || !raw.startsWith("/") || raw.startsWith("//") || /[\\\x00-\x20\x7f#]/.test(raw)) return null;
  const path = raw.split("?", 1)[0];
  if (path.includes("//") || /%(?:[0-7][\da-f])/i.test(path)) return null;
  try { decodeURIComponent(path); } catch { return null; }
  if (path.split("/").some(part => part === "." || part === "..")) return null;
  return { path: path.length > 1 ? path.replace(/\/$/, "") : path, raw };
}
