import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  canonicalTarget, CENTRAL_COOKIE, EMPLOYEE_COOKIE, gatewayRouteCookie, HTTPS_ROUTE_COOKIE, inputCookies, LOCAL_ROUTE_COOKIE,
  readGatewayConfig, routeLoginName, sealGatewaySession, TENANT_SESSION_SECONDS, unsealGatewaySession, type GatewayConfig,
} from "@/lib/atelierGateway";
import { parseActiveRoutes } from "@/lib/atelierTrustedRoutes";
import { createAtelierGateway } from "@/lib/atelierGatewayHttp";

const publicEnv = {
  ATELIER_GATEWAY_ENABLED: "true",
  ATELIER_GATEWAY_LEGACY_NAMESPACE_CHECKED: "true",
  ATELIER_GATEWAY_PUBLIC_ORIGIN: "https://atelier.example.test",
  ATELIER_GATEWAY_PORT: "38880",
  ATELIER_GATEWAY_LEGACY_PORT: "38881",
  ATELIER_GATEWAY_PLATFORM_PORT: "38882",
  ATELIER_GATEWAY_SEALING_KEY: "47".repeat(32),
  ATELIER_GATEWAY_TENANT_PORTS: JSON.stringify([{ id: "alpha", port: 38883 }, { id: "beta", port: 38884 }]),
};
const publicConfig = readGatewayConfig(publicEnv)!;

describe("atelier gateway policy", () => {
  it("is disabled by default and rejects ambiguous or invalid configuration", () => {
    expect(readGatewayConfig({})).toBeNull();
    expect(() => readGatewayConfig({ ...publicEnv, ATELIER_GATEWAY_LEGACY_NAMESPACE_CHECKED: "false" })).toThrow();
    expect(() => readGatewayConfig({ ...publicEnv, ATELIER_GATEWAY_PUBLIC_ORIGIN: "http://atelier.example.test" })).toThrow();
    expect(() => readGatewayConfig({ ...publicEnv, ATELIER_GATEWAY_TENANT_PORTS: '[{"id":"beta","port":38881}]' })).toThrow();
    expect(() => readGatewayConfig({ ...publicEnv, ATELIER_GATEWAY_TENANT_PORTS: '[{"id":"beta","port":"https://example.test/"}]' })).toThrow();
    expect(() => readGatewayConfig({ ...publicEnv, AUTH_SECRET: publicEnv.ATELIER_GATEWAY_SEALING_KEY })).toThrow();
  });

  it("selects only known local routes from login names and rejects route aliases", () => {
    expect(routeLoginName(publicConfig, "ordinary-user")).toEqual({ username: "ordinary-user", tenant: null, port: 38881 });
    expect(routeLoginName(publicConfig, "alpha:manager")).toEqual({ username: "manager", tenant: "alpha", port: 38883 });
    expect(routeLoginName(publicConfig, "alpha:already existing:username")).toEqual({ username: "already existing:username", tenant: "alpha", port: 38883 });
    for (const username of ["unknown:manager", "Alpha:manager", "alpha: foo", "constructor:user"])
      expect(routeLoginName(publicConfig, username)).toBeNull();
    expect(canonicalTarget("/platform/?reload=true")).toEqual({ path: "/platform", raw: "/platform/?reload=true" });
    for (const target of ["//external.test/", "/%70latform", "/a/%2e%2e/platform", "/a/../platform", "/a/%2fplatform", "/a/%5Cplatform", "/a//platform"])
      expect(canonicalTarget(target)).toBeNull();
    expect(inputCookies("employee_session=a; EMPLOYEE_SESSION=b")).toBeNull();
  });

  it("rejects conflicting or over-capacity routes and invalidates tickets when a port is reused", () => {
    const route = { id: "alpha", port: 38883, generation: "ab".repeat(16) };
    expect(parseActiveRoutes([route], publicConfig, 1)).toEqual([route]);
    expect(() => parseActiveRoutes([route, {...route, id:"beta", port:38884}], publicConfig, 1)).toThrow();
    expect(() => parseActiveRoutes([route, {...route, id:"beta"}], publicConfig, 2)).toThrow();
    expect(() => parseActiveRoutes([{...route, port:38881}], publicConfig, 1)).toThrow();
    expect(() => parseActiveRoutes([{...route, id:"legacy"}], publicConfig, 1)).toThrow();
    const before = {...publicConfig, generations:{alpha:route.generation}};
    const ticket = sealGatewaySession(before, "alpha", "tenant.session");
    expect(unsealGatewaySession(before, ticket)).toMatchObject({tenant:"alpha"});
    expect(unsealGatewaySession({...before, generations:{alpha:"cd".repeat(16)}}, ticket)).toBeNull();
    expect(unsealGatewaySession({...before, tenants:{}, generations:{}}, ticket)).toBeNull();
  });

  it("conceals the upstream session and rejects altered, expired or wrongly scoped tickets", () => {
    const now = 1760000000000;
    const value = "alpha.backend.signed.token";
    const ticket = sealGatewaySession(publicConfig, "alpha", value, now);
    expect(ticket).not.toContain(value);
    expect(unsealGatewaySession(publicConfig, ticket, now)).toMatchObject({ tenant: "alpha", employeeCookie: value });
    const tampered = (ticket[0] === "f" ? "a" : "f") + ticket.slice(1);
    expect(unsealGatewaySession(publicConfig, tampered, now)).toBeNull();
    expect(unsealGatewaySession(publicConfig, ticket, now + TENANT_SESSION_SECONDS * 1000)).toBeNull();
    expect(unsealGatewaySession({ ...publicConfig, tenants: { beta: 38884 } }, ticket, now)).toBeNull();
    expect(unsealGatewaySession({ ...publicConfig, tenants: { alpha: 38884, beta: 38883 } }, ticket, now)).toBeNull();
    expect(unsealGatewaySession({ ...publicConfig, origin: new URL("https://other.example.test") }, ticket, now)).toBeNull();
    expect(gatewayRouteCookie(publicConfig, ticket)).toMatch(new RegExp("^" + HTTPS_ROUTE_COOKIE + "="));
    expect(gatewayRouteCookie(publicConfig, ticket)).toContain("; Secure");
  });
});

type Hit = { server: string; path: string; cookie: string; username?: string; fwd?: string };
const hits: Hit[] = [];
const servers: Server[] = [];
let cfg: GatewayConfig;
let base: string;
let alpha: Server;
const reportedIdentity = new Map<string,string>();
const listen = (server: Server) => new Promise<number>((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    server.removeListener("error", reject);
    resolve((server.address() as AddressInfo).port);
  });
});

async function mockBackend(name: string) {
  const mock = createServer(async (req, res) => {
    if (req.url === "/api/internal/workspace-identity") {
      res.writeHead(200, { "Content-Type": "text/plain" }).end(reportedIdentity.get(name) || name);
      return;
    }
    const hit = { server: name, path: req.url || "", cookie: req.headers.cookie || "", fwd: String(req.headers["x-forwarded-host"] ?? "") } satisfies Hit;
    const receipt: Hit = hit;
    hits.push(receipt);
    if (req.url === "/api/auth/employee-login" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const data = JSON.parse(Buffer.concat(chunks).toString());
      receipt.username = data.username;
      if (data.password !== "fixture-passphrase") { res.writeHead(401).end(); return; }
      res.setHeader("Set-Cookie", [`${EMPLOYEE_COOKIE}=${name}.employee.private; HttpOnly; Path=/`, `${CENTRAL_COOKIE}=forged; Path=/`]);
    }
    if (req.url === "/api/auth/employee-logout") res.setHeader("Set-Cookie", [`${EMPLOYEE_COOKIE}=; Path=/; Max-Age=0`]);
    if (req.url === "/api/auth/manager-password" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      if (JSON.parse(Buffer.concat(chunks).toString()).currentPassword !== "fixture-passphrase") {
        res.writeHead(422).end();
        return;
      }
      res.setHeader("Set-Cookie", [`${EMPLOYEE_COOKIE}=; Path=/; Max-Age=0`]);
    }
    if (req.url === "/api/unsafe-location") { res.writeHead(302, { Location: base + "//wrong.invalid/" }).end(); return; }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ server: name }));
  });
  const port = await listen(mock);
  servers.push(mock);
  return { mock, port };
}

function request(path: string, method = "GET", data?: object, cookie?: string, extra?: HeadersInit) {
  return fetch(base + path, { method, redirect: "manual", headers: {
    origin: base, ...(data ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...extra,
  }, ...(data ? { body: JSON.stringify(data) } : {}) });
}

const logIn = (username: string, cookie?: string) =>
  request("/api/auth/employee-login", "POST", { username, password: "fixture-passphrase" }, cookie);
const onlyCookie = (res: Response, prefix: string) => res.headers.getSetCookie().find(s => s.startsWith(prefix + "="))?.split(";", 1)[0];

describe("atelier gateway over real loopback HTTP", () => {
  beforeAll(async () => {
    const legacy = await mockBackend("legacy"), platform = await mockBackend("platform");
    const a = await mockBackend("alpha"), b = await mockBackend("beta");
    alpha = a.mock;
    cfg = { ...publicConfig, origin: new URL("http://127.0.0.1:38880"), legacyPort: legacy.port, platformPort: platform.port, tenants: { alpha: a.port, beta: b.port } };
    const gateway = createAtelierGateway(cfg);
    const port = await listen(gateway);
    cfg.origin.port = String(port);
    base = cfg.origin.origin;
    servers.push(gateway);
  });
  afterAll(async () => {
    await Promise.all(servers.map(server => new Promise<void>(resolve => {
      if (!server.listening) { resolve(); return; }
      server.close(() => resolve());
      server.closeAllConnections();
    })));
  });

  it("logs into each isolated workspace on the same origin and hides each upstream credential", async () => {
    const a = await logIn("alpha:manager", `${EMPLOYEE_COOKIE}=legacy.previous; ${CENTRAL_COOKIE}=platform-only`);
    expect(a.status).toBe(200);
    expect(hits.at(-1)).toMatchObject({ server: "alpha", username: "manager", cookie: "" });
    const aTicket = onlyCookie(a, LOCAL_ROUTE_COOKIE)!;
    expect(aTicket).toBeTruthy();
    expect(a.headers.getSetCookie().join(" ")).not.toContain("alpha.employee.private");
    expect(a.headers.getSetCookie().join(" ")).not.toContain(CENTRAL_COOKIE);
    const b = await logIn("beta:manager", aTicket);
    const bTicket = onlyCookie(b, LOCAL_ROUTE_COOKIE)!;
    expect(hits.at(-1)).toMatchObject({ server: "beta", username: "manager", cookie: "" });
    expect(await (await request("/api/customer-data", "GET", undefined, aTicket)).json()).toEqual({ server: "alpha" });
    expect(hits.at(-1)?.cookie).toBe(`${EMPLOYEE_COOKIE}=alpha.employee.private`);
    expect(await (await request("/api/customer-data", "GET", undefined, bTicket + `; ${EMPLOYEE_COOKIE}=stale-legacy`)).json()).toEqual({ server: "beta" });
    expect(hits.at(-1)?.cookie).toBe(`${EMPLOYEE_COOKIE}=beta.employee.private`);

    await request("/platform", "GET", undefined, aTicket + `; ${CENTRAL_COOKIE}=central-operator`, { "x-forwarded-host": "outside.invalid" });
    expect(hits.at(-1)).toMatchObject({ server: "platform", cookie: `${CENTRAL_COOKIE}=central-operator`, fwd: cfg.origin.host });
    const logout = await request("/api/auth/employee-logout", "POST", undefined, aTicket);
    expect(logout.status).toBe(200);
    expect(onlyCookie(logout, LOCAL_ROUTE_COOKIE)).toBe(LOCAL_ROUTE_COOKIE + "=");
    expect(hits.at(-1)?.server).toBe("alpha");
  });

  it("clears the routed tenant session after a successful password change only", async () => {
    const ticket = onlyCookie(await logIn("alpha:manager"), LOCAL_ROUTE_COOKIE)!;
    const path = "/api/auth/manager-password";
    const failed = await request(path, "POST", { currentPassword: "wrong" }, ticket);
    expect(failed.status).toBe(422);
    expect(onlyCookie(failed, LOCAL_ROUTE_COOKIE)).toBeUndefined();
    const changed = await request(path, "POST", { currentPassword: "fixture-passphrase" }, ticket);
    expect(changed.status).toBe(200);
    expect(onlyCookie(changed, LOCAL_ROUTE_COOKIE)).toBe(LOCAL_ROUTE_COOKIE + "=");
    expect(hits.at(-1)).toMatchObject({ server: "alpha", path, cookie: `${EMPLOYEE_COOKIE}=alpha.employee.private` });
  });

  it("never forwards employee credentials until the configured backend identifies as the selected atelier", async () => {
    const initial = hits.length;
    expect((await request("/api/internal/workspace-identity")).status).toBe(404);
    reportedIdentity.set("beta", "alpha");
    try {
      expect((await logIn("beta:manager")).status).toBe(502);
      expect(hits.length).toBe(initial);
    } finally { reportedIdentity.delete("beta"); }
  });

  it("keeps ordinary legacy login/session working and fails closed for invalid/timed-out routes", async () => {
    const legacy = await logIn("legacy-user");
    expect(legacy.status).toBe(200);
    const ordinary = onlyCookie(legacy, EMPLOYEE_COOKIE)!;
    expect(ordinary).toBe(EMPLOYEE_COOKIE + "=legacy.employee.private");
    expect(hits.at(-1)).toMatchObject({ server: "legacy", username: "legacy-user" });
    await request("/api/customer-data", "GET", undefined, ordinary);
    expect(hits.at(-1)).toMatchObject({ server: "legacy", cookie: ordinary });
    const mark = hits.length;
    expect((await logIn("unknown:manager")).status).toBe(401);
    expect((await request("/api/customer-data", "GET", undefined, LOCAL_ROUTE_COOKIE + "=abc; " + ordinary)).status).toBe(401);
    expect((await request("/api/auth/employee-login", "POST", { username: "alpha:manager", password: "fixture-passphrase" }, undefined, { origin: "https://untrusted.invalid" })).status).toBe(403);
    expect((await request("/api/auth/employee-login", "POST", { username: "alpha:manager", password: "x".repeat(9000) })).status).toBe(413);
    expect(hits).toHaveLength(mark);

    const aTicket = onlyCookie(await logIn("alpha:manager"), LOCAL_ROUTE_COOKIE)!;
    expect((await request("/api/backups", "GET", undefined, aTicket)).status).toBe(403);
    expect((await request("/api/unsafe-location", "GET", undefined, ordinary)).status).toBe(502);
    const before = hits.length;
    await new Promise<void>(resolve => alpha.close(() => resolve()));
    expect((await request("/api/customer-data", "GET", undefined, aTicket)).status).toBe(502);
    expect(hits).toHaveLength(before);
    expect(hits.filter(h => h.server === "legacy" && h.cookie.includes("alpha.employee.private"))).toHaveLength(0);
  });
});
