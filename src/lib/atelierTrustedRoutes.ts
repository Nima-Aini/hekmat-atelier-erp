import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { WORKSPACE_ID } from "./workspaceBinding";
import type { GatewayConfig } from "./atelierGateway";

export type ActiveRoute = { id: string; port: number; generation: string };
export type RouteRegistry = { path: string; writerUid: number; capacity: number };

export function parseActiveRoutes(value: unknown, cfg: GatewayConfig, capacity: number): ActiveRoute[] {
  if (!Array.isArray(value) || value.length > capacity) throw new Error("Invalid Atelier route count.");
  const ids = new Set(["legacy", "platform"]);
  const ports = new Set([cfg.listenPort, cfg.legacyPort, cfg.platformPort]);
  return value.map((route: ActiveRoute) => {
    if (!route || typeof route !== "object" || Object.keys(route).length !== 3 ||
        typeof route.id !== "string" || !WORKSPACE_ID.test(route.id) || ids.has(route.id) ||
        !Number.isInteger(route.port) || route.port < 1024 || route.port > 65535 || ports.has(route.port) ||
        typeof route.generation !== "string" || !/^[a-f0-9]{32}$/.test(route.generation)) {
      throw new Error("Invalid or conflicting Atelier route.");
    }
    ids.add(route.id);
    ports.add(route.port);
    return { id: route.id, port: route.port, generation: route.generation };
  });
}

export function readRegistrySettings(env: NodeJS.ProcessEnv, cfg: GatewayConfig): RouteRegistry | null {
  const path = env.ATELIER_GATEWAY_TRUSTED_ROUTES;
  if (!path) return null;
  const uid = env.ATELIER_GATEWAY_REGISTRY_UID ?? "";
  const capacity = Number(env.ATELIER_GATEWAY_MAX_ACTIVE || "2");
  if (cfg.origin.protocol !== "https:" || Object.keys(cfg.tenants).length ||
      !process.getuid || !/^\d{1,10}$/.test(uid) || Number(uid) === process.getuid() ||
      !Number.isInteger(capacity) || capacity < 1 || capacity > 30 ||
      !isAbsolute(path) || resolve(path) !== path) throw new Error("Invalid operator-owned Atelier route registry configuration.");
  return { path, writerUid: Number(uid), capacity };
}

export async function activeGatewayConfig(cfg: GatewayConfig, settings: RouteRegistry): Promise<GatewayConfig> {
  const parent = dirname(settings.path);
  try {
    const dir = await lstat(parent);
    if (!dir.isDirectory() || dir.uid !== settings.writerUid || (dir.mode & 0o022) !== 0 ||
        await realpath(parent) !== parent) throw new Error("Untrusted route directory.");
    const fd = await open(settings.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const file = await fd.stat();
      if (!file.isFile() || file.uid !== settings.writerUid || (file.mode & 0o022) !== 0 || file.size > 16384) {
        throw new Error("Untrusted route registry.");
      }
      const routes = parseActiveRoutes(JSON.parse(await fd.readFile("utf8")), cfg, settings.capacity);
      return {
        ...cfg,
        tenants: Object.freeze(Object.fromEntries(routes.map(r => [r.id, r.port]))),
        generations: Object.freeze(Object.fromEntries(routes.map(r => [r.id, r.generation]))),
      };
    } finally { await fd.close(); }
  } catch {
    // Drop every tenant route on invalid or unavailable state. Never reuse stale routes.
    return { ...cfg, tenants: {}, generations: {} };
  }
}
