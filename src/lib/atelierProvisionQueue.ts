import { constants } from "node:fs";
import { link, open, readdir, unlink, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { assertPrivateDirectory, parseProvisionRequest } from "./atelierProvisioning";
import { WORKSPACE_ID } from "./workspaceBinding";

export type QueuedAtelier = { id: string; label: string };
export type QueueOutcome = "prepared" | "attention";
export const MAX_LOCAL_PROVISION_QUEUE = 30;

export function localProvisionQueueRoot(env: NodeJS.ProcessEnv = process.env) {
  return env.NODE_ENV !== "production" && env.ATELIER_PROVISION_LOCAL === "yes" ?
    env.PLATFORM_LOCAL_PROVISION_QUEUE_DIR?.trim() || null : null;
}

export function parseQueuedAtelier(value: unknown): QueuedAtelier {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid atelier request.");
  const { id, label, ...rest } = value as Record<string, unknown>;
  if (typeof id !== "string" || typeof label !== "string" || Object.keys(rest).length) throw new Error("Invalid atelier request.");
  const req = parseProvisionRequest(id, label, "1024");
  return { id: req.id, label: req.label };
}

async function smallPrivateFile(path: string) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size > 4096 || (stat.mode & 0o077) !== 0 ||
        (process.getuid && stat.uid !== process.getuid())) throw new Error("Invalid private queue data.");
    return JSON.parse(await fd.readFile("utf8")) as unknown;
  } finally { await fd.close(); }
}

export async function listLocalProvisionQueue(root: string) {
  await assertPrivateDirectory(root);
  const files = (await readdir(root)).filter(name => {
    return name.endsWith(".request.json") && WORKSPACE_ID.test(name.slice(0, -13));
  }).sort();
  if (files.length > MAX_LOCAL_PROVISION_QUEUE) throw new Error("Local provisioning queue is over capacity.");
  return Promise.all(files.map(async file => {
    const atelier = parseQueuedAtelier(await smallPrivateFile(join(root, file)));
    if (file !== atelier.id + ".request.json") throw new Error("Invalid private queue request name.");
    const result = await smallPrivateFile(join(root, atelier.id + ".result.json")).catch(error => {
      if (error?.code === "ENOENT") return null;
      throw error;
    });
    let status: QueueOutcome | "pending" = "pending";
    if (result !== null) {
      if (result !== "prepared" && result !== "attention") throw new Error("Invalid local provision status.");
      status = result;
    }
    return { ...atelier, status };
  }));
}

export async function writePrivateOnce(root: string, file: string, value: unknown) {
  const temp = join(root, ".tmp-" + randomBytes(16).toString("hex"));
  await writeFile(temp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
  try { await link(temp, join(root, file)); }
  finally { await unlink(temp); }
}

export async function enqueueLocalProvision(root: string, atelier: QueuedAtelier) {
  await assertPrivateDirectory(root);
  const lease = join(root, ".submit.lease");
  const lock = await open(lease, "wx", 0o600);
  try {
    const existing = await listLocalProvisionQueue(root);
    if (existing.length >= MAX_LOCAL_PROVISION_QUEUE) throw new Error("Local provisioning queue is full.");
    const safe = parseQueuedAtelier(atelier);
    await writePrivateOnce(root, safe.id + ".request.json", safe);
  } finally {
    await lock.close();
    await unlink(lease);
  }
}

export async function finishLocalProvision(root: string, id: string, result: QueueOutcome) {
  if (!WORKSPACE_ID.test(id)) throw new Error("Invalid workspace ID.");
  await assertPrivateDirectory(root);
  await writePrivateOnce(root, id + ".result.json", result);
}
