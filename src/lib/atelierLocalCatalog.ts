import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { WORKSPACE_ID } from "./workspaceBinding";

// Preview only. A deployment needs a separate operator identity and server-approved secret transport.
export function localCatalogRoot(env: Readonly<Record<string, string | undefined>> = process.env) {
  return env.NODE_ENV !== "production" && env.ATELIER_PROVISION_LOCAL === "yes"
    ? env.PLATFORM_LOCAL_CATALOG_DIR?.trim() || null : null;
}

function readSmallCatalogFile(file: string) {
  const descriptor = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 4096 ||
        (process.getuid && stat.uid !== process.getuid())) throw new Error("Untrusted local catalog file.");
    return JSON.parse(readFileSync(descriptor, "utf8")) as unknown;
  } finally { closeSync(descriptor); }
}

export function readLocalCatalog(env: Readonly<Record<string, string | undefined>> = process.env) {
  const root = localCatalogRoot(env);
  if (!root) return [];
  const stat = lstatSync(root);
  if (!isAbsolute(root) || resolve(root) !== root || realpathSync(root) !== root ||
      !stat.isDirectory() || (stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid()))
    throw new Error("Untrusted local catalog directory.");
  const entries = readdirSync(root).filter(name => name.endsWith(".atelier.json"));
  if (entries.length > 30) throw new Error("Local catalog is too large.");
  return entries.map(file => {
    const id = file.slice(0, -13);
    if (!WORKSPACE_ID.test(id)) throw new Error("Malformed local catalog identity.");
    const item = readSmallCatalogFile(join(root, file));
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Malformed local catalog record.");
    const value = item as Record<string, unknown>;
    if (Object.keys(value).length !== 3 || value.id !== id || typeof value.label !== "string" ||
        typeof value.databaseUrl !== "string" || new URL(value.databaseUrl).hostname !== "127.0.0.1")
      throw new Error("Malformed local catalog workspace.");
    return { id, label: value.label, databaseUrl: value.databaseUrl };
  });
}
