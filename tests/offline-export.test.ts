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
  expect(enabledFor(actor.employeeId)).toBe(false);
  vi.stubEnv("HEKMAT_OFFLINE_ENABLED", "true");
  vi.stubEnv("PLATFORM_CONTROL_ONLY", "false");
  expect(enabledFor(actor.employeeId)).toBe(true);
  expect(enabledFor(crypto.randomUUID())).toBe(false);
  vi.stubEnv("PLATFORM_CONTROL_ONLY", "true");
  expect(enabledFor(actor.employeeId)).toBe(false);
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
