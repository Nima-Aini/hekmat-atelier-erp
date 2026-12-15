import { execFile } from "node:child_process";
import { open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { finishLocalProvision, listLocalProvisionQueue, localProvisionQueueRoot, writePrivateOnce } from "../src/lib/atelierProvisionQueue";
import { localCatalogRoot } from "../src/lib/atelierLocalCatalog";
import { assertPrivateDirectory, readPrivateManifest } from "../src/lib/atelierProvisioning";

const exec = promisify(execFile);

// The operator, not the web request, controls the only destinations that can be allocated.
function approvedPorts() {
  const routes: unknown = JSON.parse(process.env.ATELIER_PROVISION_APPROVED_PORTS || "null");
  if (!routes || typeof routes !== "object" || Array.isArray(routes)) throw new Error("Provide an operator-approved workspace-to-port map.");
  const entries = Object.entries(routes);
  const seen = new Set<number>();
  for (const [id, port] of entries) {
    if (!/^[a-z][a-z0-9-]{1,39}$/.test(id) || !Number.isInteger(port) ||
        (port as number) < 1024 || (port as number) > 65535 || seen.has(port as number)) {
      throw new Error("Invalid approved workspace-to-port map.");
    }
    seen.add(port as number);
  }
  return Object.fromEntries(entries) as Record<string, number>;
}

async function processQueue() {
  const root = localProvisionQueueRoot();
  if (!root) throw new Error("The separate local provisioning worker is not enabled.");
  const catalog = localCatalogRoot();
  const state = process.env.ATELIER_PROVISION_STATE || "";
  if (!catalog || new Set([root, catalog, state]).size !== 3) throw new Error("Separate private queue, catalog and instance paths are required.");
  await Promise.all([assertPrivateDirectory(root), assertPrivateDirectory(catalog), assertPrivateDirectory(state)]);
  const map = approvedPorts();
  const lease = join(root, ".worker.lease");
  const lock = await open(lease, "wx", 0o600);
  try {
    for (const job of await listLocalProvisionQueue(root)) {
      if (job.status !== "pending" || !Object.hasOwn(map, job.id)) continue;
      try {
        await exec(process.execPath, ["--import", "tsx", "scripts/atelier-provision.ts", job.id, job.label, String(map[job.id])], { timeout: 120000 });
        const {id, label, databaseUrl} = await readPrivateManifest(join(state, job.id, "provisioned.json"));
        if (id !== job.id || label !== job.label) throw new Error("Workspace manifest differed from the request.");
        // The central console receives only its existing limited workspace connection data, not the instance auth secret.
        await writePrivateOnce(catalog, id + ".atelier.json", {id, label, databaseUrl});
      } catch {
        await finishLocalProvision(root, job.id, "attention");
        console.error("One local provisioning request needs operator attention.");
        continue;
      }
      await finishLocalProvision(root, job.id, "prepared");
    }
  } finally { await lock.close(); await unlink(lease); }
}

void processQueue().catch(() => { console.error("Local provisioning queue could not be processed."); process.exitCode = 1; });
