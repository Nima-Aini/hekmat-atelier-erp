import { PGlite } from "@electric-sql/pglite";
import { afterEach, expect, it, vi } from "vitest";
import type { PoolClient } from "pg";
import { allowed, collect, collectStructuredOfficial, parseExport } from "../src/services/offlineExport";
import { enabledFor } from "../src/services/offlineConfig";
import { POST } from "../src/app/api/atelier/offline/route";
import { ApiError } from "../src/lib/apiError";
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

it("accepts a structured-only document request with both contract and finance modules", () => {
  const valid = { ...input, modules: ["contracts", "finance"], structured: true };
  expect(parseExport(valid)).toEqual(valid);
  expect(() => parseExport({ ...valid, pdfs: true })).toThrow();
  expect(() => parseExport({ ...valid, modules: ["contracts"] })).toThrow();
  expect(() => parseExport({ ...valid, structured: false })).toThrow();
});

it("collects current and historical documents only for contracts in both allowed datasets", async () => {
  const [id, excluded, revision] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const data = {
    contracts: [{ id, status: "signed", serial: "0018" }, { id: excluded, status: "signed", serial: "0022" }],
    finance: [{ id, kind: "contract" }],
  };
  const snapshot = { templateVersion: "fardis-v1", customerName: "نسخهٔ جاری ساختگی" };
  const first = { id, serial: "0018", revision: "current", snapshot };
  const history = { id, serial: "0017", revision, snapshot: { ...snapshot, customerName: "نسخهٔ تاریخی ساختگی" } };
  const query = vi.fn().mockResolvedValueOnce({ rows: [first] }).mockResolvedValueOnce({ rows: [history] });
  const photo = Buffer.from([255, 216, 128, 255, 217]);
  const loadTemplate = vi.fn<() => Promise<[Buffer, Buffer]>>().mockResolvedValue([photo, photo]);
  const record = await collectStructuredOfficial({ query } as unknown as PoolClient, data, 5000, loadTemplate);
  expect(record.archive?.documents).toEqual([
    { contractId: id, serial: "0018", revision: "current", values: first.snapshot },
    { contractId: id, serial: "0017", revision, values: history.snapshot },
  ]);
  expect(record.archive?.template.pages).toHaveLength(2);
  expect(record.coverage).toEqual({ included: 2, missingSerial: 0, missingSnapshot: 0, missingTemplate: 0 });
  expect(query.mock.calls[0][1]).toEqual([[id]]);
  expect(query.mock.calls[1][1]).toEqual([[id], 100]);
  expect(query.mock.calls.every(([sql]) => !sql.includes("issued.json"))).toBe(true);
  expect(loadTemplate).toHaveBeenCalledOnce();
});

it("keeps running and completed dossiers in the approved range without widening project or finance access", async () => {
  const database = new PGlite();
  const project = crypto.randomUUID();
  const otherProject = crypto.randomUUID();
  const customer = crypto.randomUUID();
  const [running, completed, cancelled, hidden, revision] = Array.from({ length: 5 }, () => crypto.randomUUID());
  try {
    await database.exec(`
      CREATE TABLE employee_project_assignments (employee_id uuid, project_id uuid, permission_set jsonb, status text);
      CREATE TABLE studio_customers (id uuid, customer_id uuid);
      CREATE TABLE studio_projects (id uuid, project_id uuid, studio_customer_id uuid);
      CREATE TABLE studio_contracts (
        id uuid, studio_project_id uuid, status text, official_serial text, official_snapshot jsonb,
        contract_number text, contract_date timestamp, program_date timestamp, delivery_commitment_date timestamp,
        execution_location text, notes text
      );
      CREATE TABLE studio_contract_items (contract_id uuid, title text, quantity numeric, position integer);
      CREATE TABLE audit_logs (id uuid, entity_id uuid, entity_type text, action text, details jsonb, created_at timestamp);
      CREATE TABLE studio_calendar_events (id uuid, owner_employee_id uuid, studio_project_id uuid);
      CREATE TABLE studio_reservations (id uuid, title text, reserved_at timestamp, reserved_until timestamp, status text,
        customer_name text, mobile text, owner_employee_id uuid, viewer_employee_ids jsonb, assigned_personnel_id uuid, shared_personnel_ids jsonb);
      CREATE TABLE studio_personnel (id uuid, employee_id uuid, status text);
      CREATE TABLE reservation_managers (reservation_id uuid, personnel_id uuid);

    `);
    await database.query("INSERT INTO employee_project_assignments VALUES ($1,$2,'{}','active')", [actor.employeeId, project]);
    await database.query("INSERT INTO studio_customers VALUES ($1,$1)", [customer]);
    await database.query("INSERT INTO studio_projects VALUES ($1,$1,$3),($2,$2,$3)", [project, otherProject, customer]);
    for (const [id, projectId, status, serial] of [
      [running, project, "in_progress", "0018"], [completed, project, "completed", "0019"],
      [cancelled, project, "cancelled", "0020"], [hidden, otherProject, "completed", "0021"],
    ]) {
      await database.query(
        "INSERT INTO studio_contracts VALUES ($1,$2,$3,$4,$5::jsonb,$4,CURRENT_TIMESTAMP,NULL,NULL,NULL,NULL)",
        [id, projectId, status, serial, JSON.stringify({ templateVersion: "fardis-v1", customerName: "آزمایشی" })],
      );
    }
    await database.query(
      "INSERT INTO audit_logs VALUES ($1,$2,'studio_contract','ATELIER_OFFICIAL_PRESENTATION_CORRECTED',$3::jsonb,CURRENT_TIMESTAMP)",
      [revision, completed, JSON.stringify({
        schema: "atelier-official-revision-v1", serial: "0019",
        nextSnapshot: { templateVersion: "fardis-v1", customerName: "نسخهٔ قبلی ساختگی" },
      })],
    );
    await database.exec("BEGIN READ ONLY");
    const client = database as unknown as PoolClient;
    const { data } = await collect(client, actor, ["contracts"], new Date().toISOString(), "0018-0021");
    expect(data.contracts?.map(row => [row.id, row.status]).sort())
      .toEqual([[running, "in_progress"], [completed, "completed"]].sort());
    const jpeg = Buffer.from([255, 216, 128, 255, 217]);
    const official = await collectStructuredOfficial(client, { ...data, finance: [{ id: completed, kind: "contract" }] }, 10000, async () => [jpeg, jpeg]);
    expect(official.archive?.documents).toMatchObject([
      { contractId: completed, revision: "current", values: { customerName: "آزمایشی" } },
      { contractId: completed, revision, values: { customerName: "نسخهٔ قبلی ساختگی" } },
    ]);
    await database.exec("ROLLBACK");
  } finally {
    await database.close();
  }
}, 15000);

it("fails closed on absent, mismatched and over-budget structured documents", async () => {
  const id = crypto.randomUUID();
  const data = { contracts: [{ id, status: "signed", serial: "0018" }], finance: [{ id, kind: "contract" }] };
  const first = { id, serial: "0018", revision: "current", snapshot: { templateVersion: "fardis-v1" } };
  const loadTemplate = vi.fn<() => Promise<[Buffer, Buffer]>>();
  for (const [rows, budget, status] of [
    [[], 5000, 409],
    [[{ ...first, serial: "0999" }], 5000, 409],
    [[{ ...first, snapshot: null, missing: false }], 5000, 409],
    [[{ ...first, snapshot: null, oversized: true }], 5000, 413],
    [[first], 1, 413],
  ] as const) {
    const query = vi.fn().mockResolvedValueOnce({ rows }).mockResolvedValueOnce({ rows: [] });
    await expect(collectStructuredOfficial({ query } as unknown as PoolClient, data, budget, loadTemplate))
      .rejects.toMatchObject({ status });
  }
  expect(loadTemplate).not.toHaveBeenCalled();
});

it("keeps all authorized records while reporting unavailable official documents", async () => {
  const [present, missing, old, unnumbered] = Array.from({ length: 4 }, () => crypto.randomUUID());
  const documents = [
    { id: present, serial: "0018", revision: "current", snapshot: { templateVersion: "fardis-v1" } },
    { id: missing, serial: "0019", revision: "current", snapshot: null, missing: true },
    { id: old, serial: "0020", revision: "current", snapshot: { templateVersion: "retired-v1" } },
  ];
  const data = {
    contracts: [...documents.map(({ id, serial }) => ({ id, serial, status: "signed" })), { id: unnumbered, status: "signed" }],
    finance: [present, missing, old, unnumbered].map(id => ({ id, kind: "contract" })),
  };
  const original = JSON.stringify(data);
  const jpeg = Buffer.from([255, 216, 128, 255, 217]);
  const sources = () => ({
    query: vi.fn().mockResolvedValueOnce({ rows: documents }).mockResolvedValueOnce({ rows: [] }),
  }) as unknown as PoolClient;
  const result = await collectStructuredOfficial(sources(), data, 5000, async () => [jpeg, jpeg]);
  expect(result.archive?.documents.map(row => row.contractId)).toEqual([present]);
  expect(result.coverage).toEqual({ included: 1, missingSerial: 1, missingSnapshot: 1, missingTemplate: 1 });
  const absent = await collectStructuredOfficial(sources(), data, 5000, async () => {
    throw new ApiError(503, "not installed", "OFFICIAL_TEMPLATE_UNAVAILABLE");
  });
  expect(absent).toEqual({ coverage: { included: 0, missingSerial: 1, missingSnapshot: 1, missingTemplate: 2 } });
  expect(JSON.stringify(data)).toBe(original);
  await expect(collectStructuredOfficial(sources(), data, 5000, async () => {
    throw new ApiError(503, "invalid asset", "OFFICIAL_TEMPLATE_INTEGRITY_FAILED");
  })).rejects.toMatchObject({ code: "OFFICIAL_TEMPLATE_INTEGRITY_FAILED" });
});
