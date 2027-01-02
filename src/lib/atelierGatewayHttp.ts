import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import {
  canonicalTarget, CENTRAL_COOKIE, clearGatewayLegacyCookie, EMPLOYEE_COOKIE, EMPLOYEE_LOGIN_PATH, EMPLOYEE_LOGOUT_PATH,
  employeeValueFromSetCookie, type GatewayConfig, gatewayRouteCookie, HTTPS_ROUTE_COOKIE, inputCookies, LOCAL_ROUTE_COOKIE, MANAGER_PASSWORD_PATH,
  routeCookieName, routeLoginName, sealGatewaySession, setCookieName, tenantPort, unsealGatewaySession,
} from "./atelierGateway";

const TARGET_HOST = "127.0.0.1";
const INTERNAL_IDENTITY = "/api/internal/workspace-identity";
const LOGIN_LIMIT = 8192;
const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);
const METHODS = new Set([...SAFE, "POST", "PUT", "PATCH", "DELETE"]);
const HOPS = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection",
  "te", "trailer", "transfer-encoding", "upgrade"]);
const ROUTE_NAMES = [HTTPS_ROUTE_COOKIE.toLowerCase(), LOCAL_ROUTE_COOKIE];
const PRIVATE = new Set([EMPLOYEE_COOKIE, CENTRAL_COOKIE, ...ROUTE_NAMES]);

function sendProblem(res: ServerResponse, status: number, error: string) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", Connection: "close" });
  res.end(JSON.stringify({ success: false, error }));
}

function under(path: string, prefix: string) {
  return path === prefix || path.startsWith(prefix + "/");
}

function copyHeaders(headers: IncomingHttpHeaders) {
  const values = typeof headers.connection === "string" ? headers.connection.split(",").map(x => x.trim().toLowerCase()) : [];
  const copy: IncomingHttpHeaders = Object.create(null);
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined || HOPS.has(key) || values.includes(key)) continue;
    copy[key] = value;
  }
  return copy;
}

function safeLocation(value: string, cfg: GatewayConfig, port: number) {
  if (!value || /[\\\x00-\x20\x7f]/.test(value)) return null;
  try {
    const target = new URL(value, cfg.origin);
    if (target.username || target.password || !canonicalTarget(target.pathname + target.search)) return null;
    if (target.origin === cfg.origin.origin) return target.pathname + target.search + target.hash;
    if (target.protocol === "http:" && target.port === String(port) && ["127.0.0.1", "localhost"].includes(target.hostname)) {
      return target.pathname + target.search + target.hash;
    }
  } catch { /* malformed redirect fails closed */ }
  return null;
}

function scrubSetCookies(resCookies: string[], mode: "platform" | "legacy" | "tenant") {
  return resCookies.filter(value => {
    const name = setCookieName(value);
    if (ROUTE_NAMES.includes(name)) return false;
    if (name === CENTRAL_COOKIE) return mode === "platform";
    if (name === EMPLOYEE_COOKIE) return mode === "legacy";
    return true;
  });
}

function forwardedCookies(cookies: Map<string, string>, mode: "platform" | "legacy" | "tenant", token?: string) {
  const result = Array.from(cookies).filter(([name]) => !PRIVATE.has(name));
  if (mode === "platform" && cookies.get(CENTRAL_COOKIE)) result.push([CENTRAL_COOKIE, cookies.get(CENTRAL_COOKIE)!]);
  if (mode !== "platform" && token) result.push([EMPLOYEE_COOKIE, token]);
  return result.map(([name, value]) => name + "=" + value).join("; ");
}

class RequestProblem extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function submittedLogin(req: IncomingMessage) {
  if (req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json" || req.headers["content-encoding"]) {
    throw new RequestProblem(400, "ساختار درخواست ورود معتبر نیست.");
  }
  if (Number(req.headers["content-length"]) > LOGIN_LIMIT) throw new RequestProblem(413, "درخواست ورود بیش از حد بزرگ است.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const value of req.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    size += chunk.length;
    if (size > LOGIN_LIMIT) throw new RequestProblem(413, "درخواست ورود بیش از حد بزرگ است.");
    chunks.push(chunk);
  }
  let form: unknown;
  try { form = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); } catch { /* report a generic error */ }
  if (!form || typeof form !== "object" || Array.isArray(form)) throw new RequestProblem(400, "ساختار درخواست ورود معتبر نیست.");
  const { username, password } = form as Record<string, unknown>;
  if (typeof username !== "string" || typeof password !== "string" || !password || password.length > 1024) {
    throw new RequestProblem(400, "نام کاربری و رمز عبور الزامی است.");
  }
  return { username, password };
}

function verifyLocalWorkspace(port: number, expected: string) {
  return new Promise<boolean>((resolve) => {
    const probe = request({ host: TARGET_HOST, port, path: INTERNAL_IDENTITY,
      method: "GET", headers: { Accept: "text/plain" }, agent: false, timeout: 2500 }, (reply) => {
      if (reply.statusCode !== 200 || !reply.headers["content-type"]?.startsWith("text/plain") ||
          reply.headers["content-encoding"] || reply.headers["set-cookie"]) {
        reply.destroy(); resolve(false); return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      reply.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 64) { reply.destroy(); resolve(false); return; }
        chunks.push(chunk);
      });
      reply.on("error", () => resolve(false));
      reply.on("aborted", () => resolve(false));
      reply.on("end", () => resolve(Buffer.concat(chunks).toString("utf8") === expected));
    });
    probe.on("timeout", () => { probe.destroy(); resolve(false); });
    probe.on("error", () => resolve(false));
    probe.end();
  });
}

type Destination = { port: number; mode: "platform" | "legacy" | "tenant"; tenant?: string; employeeCookie?: string; loginBody?: Buffer; endSession?: boolean; asset?: boolean };

function forward(req: IncomingMessage, res: ServerResponse, cfg: GatewayConfig, raw: string, cookies: Map<string, string>, dst: Destination) {
  const headers = copyHeaders(req.headers);
  for (const name of Object.keys(headers)) {
    if (name === "cookie" || name === "authorization" || name === "forwarded" || name === "x-real-ip" || name.startsWith("x-forwarded-") ||
        name.startsWith("x-middleware-") || name.startsWith("x-nextjs-")) delete headers[name];
  }
  headers.host = cfg.origin.host;
  headers["x-forwarded-host"] = cfg.origin.host;
  headers["x-forwarded-proto"] = cfg.origin.protocol.slice(0, -1);
  // Never trust a browser-supplied address. An ingress with vetted client attribution is a separate release requirement.
  headers["x-forwarded-for"] = req.socket.remoteAddress || TARGET_HOST;
  const cookie = dst.asset ? "" : forwardedCookies(cookies, dst.mode, dst.employeeCookie);
  if (cookie) headers.cookie = cookie;
  if (dst.loginBody) {
    headers["content-type"] = "application/json";
    headers["content-length"] = String(dst.loginBody.length);
  }

  const upstream = request({ host: TARGET_HOST, port: dst.port, path: raw, method: req.method, headers, agent: false, timeout: under(raw.split("?", 1)[0], "/api/backups") ? 120_000 : 20_000 }, (reply) => {
    const outbound = copyHeaders(reply.headers);
    delete outbound["set-cookie"];
    for (const name of Object.keys(outbound)) if (name.startsWith("x-middleware-") || name.startsWith("x-nextjs-")) delete outbound[name];
    const rawCookies = reply.headers["set-cookie"] ?? [];
    const setCookies = dst.asset ? [] : scrubSetCookies(rawCookies, dst.mode);
    const status = reply.statusCode ?? 502;

    const redirect = reply.headers.location;
    if (redirect && !safeLocation(redirect, cfg, dst.port)) {
      reply.destroy(); sendProblem(res, 502, "پاسخ مقصد معتبر نیست."); return;
    }
    if (redirect) outbound.location = safeLocation(redirect, cfg, dst.port)!;

    if (dst.loginBody && status >= 200 && status < 300) {
      const session = employeeValueFromSetCookie(rawCookies);
      if (!session) { reply.destroy(); sendProblem(res, 502, "پاسخ ورود از مقصد معتبر نیست."); return; }
      if (dst.mode === "tenant" && dst.tenant) {
        setCookies.push(gatewayRouteCookie(cfg, sealGatewaySession(cfg, dst.tenant, session)), clearGatewayLegacyCookie(cfg));
      } else {
        setCookies.push(gatewayRouteCookie(cfg, "", 0));
      }
    }
    if (dst.endSession && dst.mode === "tenant" && status >= 200 && status < 300) {
      setCookies.push(gatewayRouteCookie(cfg, "", 0), clearGatewayLegacyCookie(cfg));
    }
    if (setCookies.length) outbound["set-cookie"] = setCookies;
    if (!dst.asset) outbound["cache-control"] = "private, no-store";
    if (dst.loginBody || dst.endSession) delete outbound.etag;
    res.writeHead(status, outbound);
    reply.on("error", () => res.destroy());
    reply.on("aborted", () => res.destroy());
    reply.pipe(res);
  });
  upstream.on("timeout", () => upstream.destroy(new Error("Workspace timed out.")));
  upstream.on("error", () => sendProblem(res, 502, "سرویس مقصد در دسترس نیست."));
  req.on("aborted", () => upstream.destroy());
  res.on("close", () => { if (!res.writableEnded) upstream.destroy(); });
  if (dst.loginBody) upstream.end(dst.loginBody);
  else req.pipe(upstream);
}

async function handle(req: IncomingMessage, res: ServerResponse, cfg: GatewayConfig) {
  const validHost = req.headersDistinct.host?.length === 1 && req.headers.host?.toLowerCase() === cfg.origin.host;
  if (!validHost) { sendProblem(res, 421, "دامنهٔ درخواست معتبر نیست."); return; }
  const target = canonicalTarget(req.url);
  const method = req.method ?? "";
  if (!target || !METHODS.has(method)) { sendProblem(res, 400, "مسیر درخواست معتبر نیست."); return; }
  if (!SAFE.has(method) && (req.headers.origin !== cfg.origin.origin || req.headers["sec-fetch-site"] === "cross-site")) {
    sendProblem(res, 403, "مبدأ درخواست مجاز نیست."); return;
  }
  const cookies = inputCookies(req.headers.cookie);
  if (!cookies) { sendProblem(res, 400, "اطلاعات نشست معتبر نیست."); return; }
  const { path, raw } = target;
  if (under(path, "/api/internal")) { sendProblem(res, 404, "مسیر یافت نشد."); return; }

  if (under(path, "/platform") || under(path, "/api/platform")) {
    forward(req, res, cfg, raw, cookies, { port: cfg.platformPort, mode: "platform" });
    return;
  }

  if (path === EMPLOYEE_LOGIN_PATH && method === "POST") {
    const data = await submittedLogin(req);
    const routed = routeLoginName(cfg, data.username);
    if (!routed) { sendProblem(res, 401, "نام کاربری یا رمز عبور نادرست است."); return; }
    if (routed.tenant && !await verifyLocalWorkspace(routed.port, routed.tenant)) {
      sendProblem(res, 502, "هویت سرویس آتلیه قابل تأیید نیست."); return;
    }
    forward(req, res, cfg, raw, cookies, { port: routed.port, mode: routed.tenant ? "tenant" : "legacy",
      ...(routed.tenant ? { tenant: routed.tenant } : {}), loginBody: Buffer.from(JSON.stringify({ username: routed.username, password: data.password })) });
    return;
  }
  if (under(path, "/_next/static")) {
    forward(req, res, cfg, raw, cookies, { port: cfg.legacyPort, mode: "legacy", asset: true });
    return;
  }
  if (path === "/employee-login" && method === "GET") {
    forward(req, res, cfg, raw, cookies, { port: cfg.legacyPort, mode: "legacy" });
    return;
  }

  const hasTicket = ROUTE_NAMES.some(name => cookies.has(name));
  if (hasTicket) {
    const chosen = routeCookieName(cfg).toLowerCase();
    const ambiguous = ROUTE_NAMES.some(name => name !== chosen && cookies.has(name));
    const ticket = !ambiguous ? unsealGatewaySession(cfg, cookies.get(chosen) ?? "") : null;
    if (!ticket) { sendProblem(res, 401, "نشست آتلیه معتبر نیست؛ دوباره وارد شوید."); return; }
    const port = tenantPort(cfg, ticket.tenant);
    if (!port) { sendProblem(res, 503, "سرویس آتلیه در دسترس نیست."); return; }
    if (!cfg.tenantBackups && under(path, "/api/backups")) { sendProblem(res, 403, "پشتیبان‌گیری در این حالت آزمایشی غیرفعال است."); return; }
    if (!await verifyLocalWorkspace(port, ticket.tenant)) { sendProblem(res, 502, "هویت سرویس آتلیه قابل تأیید نیست."); return; }
    forward(req, res, cfg, raw, cookies, { port, mode: "tenant", tenant: ticket.tenant, employeeCookie: ticket.employeeCookie,
      endSession: method === "POST" && (path === EMPLOYEE_LOGOUT_PATH || path === MANAGER_PASSWORD_PATH) });
    return;
  }

  forward(req, res, cfg, raw, cookies, { port: cfg.legacyPort, mode: "legacy", employeeCookie: cookies.get(EMPLOYEE_COOKIE) });
}

export function createAtelierGateway(cfg: GatewayConfig, loadRoutes?: () => Promise<GatewayConfig>) {
  return createServer({ headersTimeout: 10_000, requestTimeout: 30_000, maxHeaderSize: 16_384 }, (req, res) => {
    void (loadRoutes ? loadRoutes() : Promise.resolve(cfg)).then(active => handle(req, res, active)).catch((error: unknown) => {
      if (error instanceof RequestProblem) sendProblem(res, error.status, error.message);
      else sendProblem(res, 502, "درخواست به سرویس آتلیه انجام نشد.");
    });
  });
}
