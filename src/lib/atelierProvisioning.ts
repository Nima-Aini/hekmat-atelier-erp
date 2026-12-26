import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { mkdir, lstat, mkdtemp, open, realpath, rename, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { WORKSPACE_ID } from "./workspaceBinding";

export type ProvisionRequest = { id: string; label: string; port: number };
export type WorkspaceManifest = {
  version: 1;
  id: string;
  label: string;
  port: number;
  database: string;
  role: string;
  databaseUrl: string;
  environment: Record<string, string>;
};

export function parseProvisionRequest(id: string, label: string, portValue: string): ProvisionRequest {
  if (!WORKSPACE_ID.test(id) || id === "legacy" || id === "platform") throw new Error("Invalid or reserved atelier ID.");
  const cleanLabel = label.trim();
  if (!cleanLabel || cleanLabel.length > 100 || /[\u0000-\u001f\u007f]/u.test(cleanLabel)) throw new Error("Invalid atelier label.");
  if (!/^\d{4,5}$/.test(portValue)) throw new Error("Invalid atelier backend port.");
  const port = Number(portValue);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid atelier backend port.");
  return { id, label: cleanLabel, port };
}

export function checkedOperatorUrl(value: string) {
  try {
    const url = new URL(value);
    if (!["postgres:", "postgresql:"].includes(url.protocol) || url.hostname !== "127.0.0.1" ||
        !url.port || url.pathname !== "/postgres" || !url.username || !url.password || url.search || url.hash) throw new Error();
    return url;
  } catch {
    throw new Error("The operator connection must target the local disposable cluster's postgres database.");
  }
}

export function postgresScramVerifier(secret: string) {
  // Provisioned secrets are generated ASCII, so SCRAM SASLprep is an identity transform.
  if (!/^[0-9a-f]{64}$/.test(secret)) throw new Error("Invalid generated credential.");
  const salt = randomBytes(16), iterations = 4096;
  const salted = pbkdf2Sync(secret, salt, iterations, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const stored = createHash("sha256").update(clientKey).digest("base64");
  const server = createHmac("sha256", salted).update("Server Key").digest("base64");
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${stored}:${server}`;
}

export function makeWorkspaceManifest(req: ProvisionRequest, operator: URL, root: string): WorkspaceManifest {
  const part = req.id.replaceAll("-", "_");
  const database = "hekmat_atelier_" + part;
  const role = "hekmat_role_" + part;
  const dbUrl = new URL(operator);
  dbUrl.username = role;
  dbUrl.password = randomBytes(32).toString("hex");
  dbUrl.pathname = "/" + database;
  const databaseUrl = dbUrl.toString();
  return {
    version: 1, ...req, database, role, databaseUrl,
    environment: {
      ATELIER_WORKSPACE_ID: req.id, DB_DRIVER: "postgres", DATABASE_URL: databaseUrl,
      AUTH_SECRET: randomBytes(32).toString("hex"),
      HOSTNAME: "127.0.0.1", PORT: String(req.port),
      PLATFORM_ACCOUNTS_ENABLED: "false",
      BACKUP_STORAGE_DRIVER: "local", BACKUP_LOCAL_PATH: join(root, req.id, "backups"),
      RESTORE_ALLOW_ACTIVATION: "false",
      ALLOW_DEV_ADMIN_BOOTSTRAP: "false",
    },
  };
}

export async function assertPrivateDirectory(directory: string) {
  if (!isAbsolute(directory) || resolve(directory) !== directory) throw new Error("Use a canonical absolute private state path.");
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 ||
      (process.getuid && stat.uid !== process.getuid()) || await realpath(directory) !== directory) {
    throw new Error("Provisioning state must be an owner-only directory without symlinks.");
  }
}

export async function readPrivateManifest(file: string): Promise<WorkspaceManifest> {
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 16384 ||
        (process.getuid && stat.uid !== process.getuid())) throw new Error("Invalid private workspace manifest.");
    return JSON.parse(await fd.readFile("utf8")) as WorkspaceManifest;
  } finally { await fd.close(); }
}

export async function createWorkspaceState(path: string) {
  await mkdir(path, { mode: 0o700 });
  await mkdir(join(path, "backups"), { mode: 0o700 });
}

async function syncDirectory(path: string) {
  const descriptor = await open(path, constants.O_RDONLY);
  try { await descriptor.sync(); } finally { await descriptor.close(); }
}

export async function createWorkspaceIntent(root: string, manifest: WorkspaceManifest) {
  const staging = await mkdtemp(join(root, ".intent-"));
  try {
    await mkdir(join(staging, "backups"), { mode: 0o700 });
    const descriptor = await open(join(staging, "intent.json"), "wx", 0o600);
    try {
      await descriptor.writeFile(JSON.stringify(manifest) + "\n");
      await descriptor.sync();
    } finally { await descriptor.close(); }
    await syncDirectory(staging);
    await rename(staging, join(root, manifest.id));
    await syncDirectory(root);
  } finally { await rm(staging, { recursive: true, force: true }); }
}

export async function writeWorkspaceManifest(path: string, data: WorkspaceManifest) {
  const temporary = join(path, ".provisioned-" + randomBytes(16).toString("hex"));
  try {
    const descriptor = await open(temporary, "wx", 0o600);
    try {
      await descriptor.writeFile(JSON.stringify(data, null, 2) + "\n");
      await descriptor.sync();
    } finally { await descriptor.close(); }
    await rename(temporary, join(path, "provisioned.json"));
    await syncDirectory(path);
  } finally { await rm(temporary, { force: true }); }
}
