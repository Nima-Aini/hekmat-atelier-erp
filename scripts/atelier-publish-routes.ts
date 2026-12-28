import { constants } from "node:fs";
import { lstat, mkdtemp, open, realpath, rename, rmdir, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { readGatewayConfig } from "../src/lib/atelierGateway";
import { parseActiveRoutes } from "../src/lib/atelierTrustedRoutes";

async function publish() {
  const [input, output, ...extra] = process.argv.slice(2);
  if (!input || !output || extra.length || !isAbsolute(output) || resolve(output) !== output || !process.getuid) {
    throw new Error("Provide an operator manifest and an absolute canonical registry path.");
  }
  const uid = process.getuid();
  // Only the route ports are needed. Do not share the gateway session key with the registry writer.
  const cfg = readGatewayConfig({
    ...process.env,
    ATELIER_GATEWAY_ENABLED: "true",
    ATELIER_GATEWAY_TENANT_PORTS: "[]",
    ATELIER_GATEWAY_SEALING_KEY: "00".repeat(32),
  });
  const capacity = Number(process.env.ATELIER_GATEWAY_MAX_ACTIVE || "2");
  if (!cfg || cfg.origin.protocol !== "https:" || !Number.isInteger(capacity) || capacity < 1 || capacity > 30) {
    throw new Error("Invalid route capacity or ingress configuration.");
  }
  const parent = dirname(output);
  const dir = await lstat(parent);
  if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o022) !== 0 || await realpath(parent) !== parent) {
    throw new Error("The registry directory must be protected and owned by this operator.");
  }
  const fd = await open(input, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const routes = await (async () => {
    try {
      const file = await fd.stat();
      if (!file.isFile() || file.uid !== uid || (file.mode & 0o022) !== 0 || file.size > 16384) {
        throw new Error("Invalid operator manifest.");
      }
      return parseActiveRoutes(JSON.parse(await fd.readFile("utf8")), cfg, capacity);
    } finally { await fd.close(); }
  })();
  for (const route of routes) {
    const response = await fetch(`http://127.0.0.1:${route.port}/api/internal/workspace-identity`, {
      redirect: "error", signal: AbortSignal.timeout(2000),
    });
    if (!response.ok || (await response.text()) !== route.id) throw new Error("An Atelier runtime identity did not match.");
    const ready = await fetch(`http://127.0.0.1:${route.port}/api/readiness`, { redirect: "error", signal: AbortSignal.timeout(2000) });
    if (!ready.ok || (await ready.json()).status !== "ready") throw new Error("An Atelier runtime is not ready.");
  }
  const scratch = await mkdtemp(join(parent, ".routes-"));
  const file = join(scratch, "routes.json");
  try {
    const result = await open(file, "wx", 0o644);
    try { await result.writeFile(JSON.stringify(routes) + "\n"); await result.sync(); }
    finally { await result.close(); }
    await rename(file, output);
    const directory = await open(parent, constants.O_RDONLY);
    try { await directory.sync(); } finally { await directory.close(); }
  } finally {
    await unlink(file).catch(() => undefined);
    await rmdir(scratch);
  }
  console.info("Atelier route registry replaced.");
}
void publish().catch(() => { console.error("Atelier registry publication failed. Verify the operator manifest and runtimes."); process.exitCode = 1; });
