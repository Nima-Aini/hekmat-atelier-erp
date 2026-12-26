import { afterEach, expect, it, vi } from "vitest";
import type { PoolClient } from "pg";
import { allowed, collect, parseExport } from "../src/services/offlineExport";
import { enabledFor } from "../src/services/offlineConfig";
import { POST } from "../src/app/api/atelier/offline/route";
vi.mock("@/db", () => ({ pool: {}, activeDatabaseDriver: "postgres" }));
vi.mock("@/services/access", () => ({ getEmployeeContext: async () => null }));
afterEach(() => vi.unstubAllEnvs());
const actor = {
  employeeName: "منشی",
  employeeId: crypto.randomUUID(),
  permissions: new Set(["studio.customers.view", "studio.contract.view"]),
};
const input = {
  password: "synthetic-passphrase",
  pdfs: false,
  modules: ["customers"],
};
it("denies default, other accounts and central control plane", () => {
  vi.stubEnv("HEKMAT_OFFLINE_ENABLED", "false");
  vi.stubEnv("HEKMAT_OFFLINE_EMPLOYEES", actor.employeeId);
  expect(enabledFor("admin")).toBe(false);
  vi.stubEnv("HEKMAT_OFFLINE_ENABLED", "true");
  vi.stubEnv("PLATFORM_CONTROL_ONLY", "false");
  expect(enabledFor("admin")).toBe(false);
  vi.stubEnv("HEKMAT_OFFLINE_MANAGERS","true");
  expect(enabledFor("admin")).toBe(true);
  for (const role of [actor.employeeId, "platform_admin", "secretary", "employee", undefined]) expect(enabledFor(role)).toBe(false);
  vi.stubEnv("PLATFORM_CONTROL_ONLY", "true");
  expect(enabledFor("admin")).toBe(false);
});
it("rejects supplied identity, role, paths and non-module selections", () => {
  expect(parseExport(input)).toEqual(input);
  for (const extra of [
    { user: actor.employeeId },
    { role: "admin" },
    { atelier: "demo-b" },
    { path: "../file" },
    { modules: ["__proto__"] },
    { modules: ["customers", "customers"] },
    { password: "short" },
  ])
    expect(() => parseExport({ ...input, ...extra })).toThrow();
});
it("does not issue restricted queries", async () => {
  const query = vi.fn();
  expect(allowed(actor)).toEqual(["customers", "contracts"]);
  expect(allowed({ ...actor, permissions: new Set(["*"]) })).toHaveLength(11);
  await expect(
    collect(
      { query } as unknown as PoolClient,
      actor,
      ["finance"],
      new Date().toISOString(),
    ),
  ).rejects.toMatchObject({ status: 403 });
  expect(query).not.toHaveBeenCalled();
});
it("binds only assigned projects with no explicit deny", async () => {
  const id = crypto.randomUUID();
  const query = vi
    .fn()
    .mockResolvedValueOnce({
      rows: [
        { project_id: id, permission_set: {} },
        {
          project_id: crypto.randomUUID(),
          permission_set: { "studio.contract.view": false },
        },
      ],
    })
    .mockResolvedValue({ rows: [] });
  await collect(
    { query } as unknown as PoolClient,
    actor,
    ["contracts"],
    new Date().toISOString(),
  );
  expect(query.mock.calls[1][0]).toContain("p.project_id=ANY($1)");
  expect(query.mock.calls[1][1]).toEqual([[id]]);
});
it("denies cross-origin and oversized bodies before processing", async () => {
  const url = "https://test.invalid";
  const send = (origin: string, body: string) =>
    POST(
      new Request(url, {
        method: "POST",
        headers: {
          host: "test.invalid",
          origin,
          "content-type": "application/json",
        },
        body,
      }),
    );
  expect(
    (await send("https://other.invalid", JSON.stringify(input))).status,
  ).toBe(403);
  expect((await send(url, "x".repeat(4097))).status).toBe(413);
});
it("limits dossier requests to an explicit four-digit interval and related modules", () => {
  const valid = {
    ...input,
    modules: ["customers", "finance", "contracts"],
    serials: "1101-1104",
  };
  expect(parseExport(valid)).toEqual(valid);
  for (const serials of [
    "1104-1101",
    "1-2",
    "0001-0010'",
    "۱۱۰۱-۱۱۰۲",
    null,
    [],
  ])
    expect(() => parseExport({ ...valid, serials })).toThrow();
  expect(() =>
    parseExport({ ...valid, modules: ["contracts", "visits"] }),
  ).toThrow();
  expect(() => parseExport({ ...valid, modules: ["customers"] })).toThrow();
});
it("binds both access lists before restricting serials", async () => {
  const id = crypto.randomUUID();
  const query = vi
    .fn()
    .mockResolvedValueOnce({ rows: [{ project_id: id, permission_set: {} }] })
    .mockResolvedValue({ rows: [] });
  await expect(
    collect(
      { query } as unknown as PoolClient,
      actor,
      ["contracts"],
      new Date().toISOString(),
      "1101-1104",
    ),
  ).rejects.toMatchObject({ status: 422 });
  expect(query.mock.calls[1][0]).toContain(
    "c.official_serial BETWEEN $2 AND $3",
  );
  expect(query.mock.calls[1][1]).toEqual([[id], "1101", "1104", [id]]);
});
