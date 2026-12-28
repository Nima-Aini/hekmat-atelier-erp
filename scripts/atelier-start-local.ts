import { spawn } from "node:child_process";
import { join } from "node:path";
import { assertPrivateDirectory, checkedOperatorUrl, parseProvisionRequest, readPrivateManifest } from "../src/lib/atelierProvisioning";

async function start() {
  const [id, ...args] = process.argv.slice(2);
  if (!id || args.length || process.env.ATELIER_PROVISION_LOCAL !== "yes") throw new Error("Local atelier launch is disabled.");
  const root = process.env.ATELIER_PROVISION_STATE || "";
  const { id: cleanId } = parseProvisionRequest(id, id, "1024");
  await assertPrivateDirectory(root);
  const dir = join(root, cleanId);
  await assertPrivateDirectory(dir);
  await assertPrivateDirectory(join(dir, "backups"));
  const value = await readPrivateManifest(join(dir, "provisioned.json"));
  const scope = parseProvisionRequest(value.id, value.label, String(value.port));
  const db = new URL(value.databaseUrl);
  const controlShape = new URL(db);
  controlShape.pathname = "/postgres";
  checkedOperatorUrl(controlShape.toString());
  const part = cleanId.replaceAll("-", "_");
  if (value.version !== 1 || scope.id !== cleanId || db.pathname !== "/hekmat_atelier_" + part ||
      db.username !== "hekmat_role_" + part || !/^[a-f0-9]{64}$/.test(value.environment.AUTH_SECRET ?? "")) {
    throw new Error("Local atelier manifest did not match the requested isolation scope.");
  }
  // Rebuild an allowlisted environment. Do not copy integration, restore, central access, or operator credentials.
  const runtime: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TZ: process.env.TZ,
    LANG: process.env.LANG,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    HOSTNAME: "127.0.0.1",
    PORT: String(scope.port),
    ATELIER_WORKSPACE_ID: cleanId,
    DB_DRIVER: "postgres",
    DATABASE_URL: value.databaseUrl,
    AUTH_SECRET: value.environment.AUTH_SECRET,
    SECURE_COOKIES: "true",
    PLATFORM_ACCOUNTS_ENABLED: "false",
    BACKUP_STORAGE_DRIVER: "local",
    BACKUP_LOCAL_PATH: join(dir, "backups"),
    RESTORE_ALLOW_ACTIVATION: "false",
    ALLOW_DEV_ADMIN_BOOTSTRAP: "false",
  };
  const entrypoint = join(process.cwd(), ".next", "standalone", "server.js");
  const child = spawn(process.execPath, [entrypoint], { env: runtime, shell: false, stdio: "inherit" });
  child.on("error", () => { console.error("Could not start the prebuilt isolated application."); process.exitCode = 1; });
  child.on("exit", (code) => { process.exitCode = code ?? 1; });
  process.once("SIGTERM", () => { child.kill("SIGTERM"); });
  process.once("SIGINT", () => { child.kill("SIGINT"); });
}

void start().catch(() => { console.error("Isolated application launch was blocked; verify private manifest and build."); process.exitCode = 1; });
