import { chmod, lstat, mkdtemp, mkdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertPrivateDirectory, checkedOperatorUrl, createWorkspaceState, makeWorkspaceManifest,
  parseProvisionRequest, readPrivateManifest, writeWorkspaceManifest } from "../src/lib/atelierProvisioning";

describe("disabled local atelier provisioning contract", () => {
  const fixture = "postgresql://disposable_operator:fixture%23pw@127.0.0.1:55439/postgres";
  it("only accepts explicit localhost operator credentials and validated, unambiguous workspace identities", () => {
    expect(checkedOperatorUrl(fixture).hostname).toBe("127.0.0.1");
    expect(() => checkedOperatorUrl("postgresql://u:p@real.example:5432/postgres")).toThrow("disposable");
    expect(() => checkedOperatorUrl(fixture + "?host=not-local")).toThrow("disposable");
    expect(() => checkedOperatorUrl(fixture.replace("/postgres", "/customer_db"))).toThrow("disposable");
    for (const id of ["legacy", "platform", "a", "foo_bar", "../foo", "a;b", "A-ONE"]) expect(() => parseProvisionRequest(id, "X", "3101")).toThrow();
    for (const port of ["80", "65536", "5000.0", "Abcd"]) expect(() => parseProvisionRequest("beta", "X", port)).toThrow();
  });

  it("creates distinct credentials and backup scopes without inheriting operator or legacy secrets", () => {
    const source = checkedOperatorUrl(fixture);
    const a = makeWorkspaceManifest(parseProvisionRequest("atelier-one", " آتلیه اول ", "3111"), source, "/tmp/provision");
    const b = makeWorkspaceManifest(parseProvisionRequest("atelier-two", "آتلیه دوم", "3112"), source, "/tmp/provision");
    expect(a.label).toBe("آتلیه اول");
    expect(a.database).toBe("hekmat_atelier_atelier_one");
    expect(a.role).toBe("hekmat_role_atelier_one");
    expect(a.environment.AUTH_SECRET).not.toBe(b.environment.AUTH_SECRET);
    expect(new URL(a.databaseUrl).password).not.toBe(new URL(b.databaseUrl).password);
    expect(a.environment.BACKUP_LOCAL_PATH).not.toBe(b.environment.BACKUP_LOCAL_PATH);
    expect(a.environment.RESTORE_ALLOW_ACTIVATION).toBe("false");
    expect(JSON.stringify(a)).not.toContain("disposable_operator");
    expect(JSON.stringify(a)).not.toContain("fixture%23pw");
  });

  it.skipIf(process.platform === "win32")("writes an owner-only manifest and rejects public or symlink state", async () => {
    const root = await mkdtemp(join(tmpdir(), "atelier-private-fixture-"));
    try {
      await assertPrivateDirectory(root);
      const dir = join(root, "alpha");
      await createWorkspaceState(dir);
      const path = join(dir, "provisioned.json");
      const data = makeWorkspaceManifest(parseProvisionRequest("alpha", "Alpha", "3111"), checkedOperatorUrl(fixture), root);
      await writeWorkspaceManifest(dir, data);
      expect((await lstat(path)).mode & 0o777).toBe(0o600);
      expect((await lstat(join(dir, "backups"))).mode & 0o777).toBe(0o700);
      expect(await readPrivateManifest(path)).toEqual(data);
      expect(await readFile(path, "utf8")).toContain("hekmat_atelier_alpha");
      const link = join(root, "manifest-link");
      await symlink(path, link);
      await expect(readPrivateManifest(link)).rejects.toThrow();
      const broad = join(root, "broad");
      await mkdir(broad);
      await chmod(broad, 0o755);
      await expect(assertPrivateDirectory(broad)).rejects.toThrow("owner-only");
    } finally { await rm(root, { force: true, recursive: true }); }
  });
});

it.skipIf(process.platform === "win32")("keeps local requests atomic, unique, credential-free and never enables the queue in production", async () => {
  const { enqueueLocalProvision, finishLocalProvision, listLocalProvisionQueue, localProvisionQueueRoot, parseQueuedAtelier } = await import("../src/lib/atelierProvisionQueue");
  const root = await mkdtemp(join(tmpdir(), "atelier-queue-fixture-"));
  try {
    expect(localProvisionQueueRoot({ NODE_ENV: "production", PLATFORM_LOCAL_PROVISION_QUEUE_DIR: root, ATELIER_PROVISION_LOCAL: "yes" })).toBeNull();
    expect(localProvisionQueueRoot({ NODE_ENV: "development", PLATFORM_LOCAL_PROVISION_QUEUE_DIR: root })).toBeNull();
    expect(localProvisionQueueRoot({ NODE_ENV: "development", PLATFORM_LOCAL_PROVISION_QUEUE_DIR: root, ATELIER_PROVISION_LOCAL: "yes" })).toBe(root);
    expect(() => parseQueuedAtelier({ id: "alpha", label: "Alpha", databaseUrl: "private" })).toThrow();
    await enqueueLocalProvision(root, { id: "alpha", label: "Alpha" });
    await expect(enqueueLocalProvision(root, { id: "alpha", label: "Alpha duplicate" })).rejects.toThrow();
    expect(await listLocalProvisionQueue(root)).toEqual([{ id: "alpha", label: "Alpha", status: "pending" }]);
    await finishLocalProvision(root, "alpha", "prepared");
    expect(await listLocalProvisionQueue(root)).toEqual([{ id: "alpha", label: "Alpha", status: "prepared" }]);
    expect(await readFile(join(root,"alpha.request.json"),"utf8")).toBe('{"id":"alpha","label":"Alpha"}');
  } finally { await rm(root,{force:true,recursive:true}); }
});
