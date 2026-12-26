import {checkInstaller,releaseDir,releaseHash} from "./common-installer";
import { provisionPages } from "./official-pages";
import { spawn, type ChildProcess } from "node:child_process";
import { constants } from "node:fs";
import { readFile, lstat, mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { liveWorkspaceId } from "../src/lib/atelierLiveProvision";

type Spec = { id: string; generation: string; databaseUrl: string; restoreUrl: string; authSecret: string };
let active: ChildProcess | undefined;
let current: string | undefined;
let nextStart = 0;
let reading = false;
let stopping = false;

const slot = process.argv[2];
const data = "/var/lib/hekmat-atelier-slot-" + slot;
const port = process.env["ATELIER_SLOT_" + slot + "_PORT"];
const specPath = "/var/lib/hekmat-atelier-live/slots/" + slot + "/workspace.json";

async function specification() {
  const fd = await open(specPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.uid !== Number(process.env.ATELIER_OPERATOR_UID) || stat.gid !== process.getgid?.() ||
      (stat.mode & 0o777) !== 0o640 || stat.size > 4096) throw new Error("Untrusted runtime specification.");
    const spec = JSON.parse(await fd.readFile("utf8")) as Spec;
    const url = new URL(spec.databaseUrl);
    const target = new URL(spec.restoreUrl);
    const part = spec.id.replaceAll("-", "_");
    if (!liveWorkspaceId(spec.id) || !/^[a-f0-9]{32}$/.test(spec.generation) || !/^[a-f0-9]{64}$/.test(spec.authSecret) ||
        url.protocol !== "postgresql:" || url.host !== "127.0.0.1:55432" || url.pathname !== "/hekmat_atelier_" + part ||
        url.username !== "hekmat_role_" + part || !/^[a-f0-9]{64}$/.test(url.password) || url.hash || url.search ||
        target.protocol !== url.protocol || target.host !== url.host || target.pathname !== "/hekmat_atelier_restore_" + part ||
        target.username !== "hekmat_restore_" + part || !/^[a-f0-9]{64}$/.test(target.password) || target.hash || target.search) {
      throw new Error("Runtime specification does not identify this dedicated cluster.");
    }
    return spec;
  } finally { await fd.close(); }
}

function stop() {
  if (active && !active.killed) {
    const child = active;
    child.kill("SIGTERM");
    setTimeout(() => { if (active === child) child.kill("SIGKILL"); }, 8000).unref();
  }
}

async function managerConfig(id:string):Promise<Record<string,string>> {
  const file=join("/var/lib/hekmat-atelier-live/slots",slot,"offline.json");
  const marker=await lstat("/etc/hekmat/managers.enabled");
  if(!marker.isFile() || marker.uid!==0 || (marker.mode&0o022)) return {};
  const fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const s=await fd.stat();
    if(!s.isFile() || s.uid!==Number(process.env.ATELIER_OPERATOR_UID) ||
       s.gid!==process.getgid?.() || (s.mode&0o777)!==0o640 || s.size>4096) return {};
    const item=JSON.parse(await fd.readFile("utf8"));
    if(item.id!==id || !/^[a-f0-9]{64}$/.test(item.fingerprint)) return {};
    const proof=await lstat("/var/backups/hekmat-manager/ready/"+id+"-"+item.fingerprint);
    if(proof.mtimeMs>Date.now()||!proof.isFile() || proof.uid!==0 || (proof.mode&0o022) || Date.now()-proof.mtimeMs>36*3600000) return {};
    const receipt="/var/backups/hekmat-manager/ready/"+id+"-"+item.fingerprint;
    if((await readFile(receipt,"utf8"))!== (await readFile("/proc/sys/kernel/random/boot_id","utf8")).trim())return {};
    await checkInstaller();
    return {
      HEKMAT_OFFLINE_MANAGERS:"true", HEKMAT_OFFLINE_ENABLED:"true", HEKMAT_SLOT_ID:slot, HEKMAT_OPERATOR_UID:String(s.uid),
      HEKMAT_OFFLINE_SIGNING_KEY_FILE:file, HEKMAT_TENANT_CERT:file,
      HEKMAT_OFFLINE_FINGERPRINT:item.fingerprint, HEKMAT_ROOT_PUBLIC_FILE:"/etc/hekmat/root.pem",
      HEKMAT_OFFLINE_PDF_ARCHIVE:join(data,id,"issued"),HEKMAT_INSTALLER_DIR:releaseDir,
      HEKMAT_SHA_0:releaseHash,
    };
  } finally {await fd.close();}
}

// systemd supplies only the derived credential. Ignore stale per-slot overrides.
async function geminiKey() {
  const directory = process.env.CREDENTIALS_DIRECTORY;
  if (directory !== "/run/credentials/hekmat-atelier-runtime@" + slot + ".service") throw new Error("Missing credential directory.");
  const key = await readFile(join(directory, "gemini"), "utf8");
  if (!/^[A-Za-z0-9._-]{16,256}$/.test(key)) throw new Error("Invalid runtime credential.");
  return key;
}

async function apply() {
  if (reading || stopping) return;
  reading = true;
  try {
    const spec = await specification().catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") console.error("Atelier slot received an invalid specification.");
      return null;
    });
    const offline = spec ? await managerConfig(spec.id).catch(() => ({} as Record<string,string>)) : {};
    const wanted = spec && spec.id + ":" + spec.generation + ":" + (offline.HEKMAT_OFFLINE_FINGERPRINT || "off");
    if (active) {
      if (current !== wanted) stop();
      return;
    }
    if (!spec || Date.now() < nextStart) return;
    const workspace = join(data, spec.id);
    const backups = join(workspace, "backups");
    const templates = join(workspace, "templates");
    for (const dir of [workspace, backups, templates]) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const stat = await lstat(dir);
      if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) throw new Error("Unsafe tenant data directory.");
    }
    try { await provisionPages(templates); }
    catch { console.warn("atelier.templates.review",spec.id); }
    const key = await geminiKey();
    if (stopping) return;
    current = wanted ?? undefined;
    const child = spawn(process.execPath, [".next/standalone/server.js"], {
      env: {
        ...offline, GEMINI_API_KEY: key, PATH: process.env.PATH, HOME: workspace, TZ: "Asia/Tehran", NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1", HOSTNAME: "127.0.0.1", PORT: port,
        APP_ENV: "staging", GIT_SHA: process.env.GIT_SHA, AUTH_SECRET: spec.authSecret,
        ATELIER_WORKSPACE_ID: spec.id, DB_DRIVER: "postgres", DATABASE_URL: spec.databaseUrl,
        SECURE_COOKIES: "true", PLATFORM_ACCOUNTS_ENABLED: "false",
        BACKUP_STORAGE_DRIVER: "local", BACKUP_LOCAL_PATH: backups, ATELIER_OFFICIAL_TEMPLATE_DIR: templates,
        RESTORE_TARGET_DATABASE_URL: spec.restoreUrl, RESTORE_ALLOW_ACTIVATION: "false", ALLOW_DEV_ADMIN_BOOTSTRAP: "false",
        PG_DUMP_BIN: "/usr/lib/postgresql/16/bin/pg_dump",
        PG_RESTORE_BIN: "/usr/lib/postgresql/16/bin/pg_restore",
      },
      stdio: "inherit", shell: false,
    });
    active = child;
    child.once("error", () => { console.error("Atelier runtime could not launch."); });
    child.once("close", () => { active = undefined; current = undefined; nextStart = Date.now() + 5000; });
  } finally { reading = false; }
}

if ((slot !== "1" && slot !== "2") || !port || !/^[0-9]{4,5}$/.test(port) || !process.getuid?.()) {
  throw new Error("This launcher requires an approved non-root runtime slot.");
}
const scan = () => { void apply().catch(() => { console.error("Atelier slot reconciliation failed."); stop(); }); };
const interval = setInterval(scan, 2000);
scan();
process.once("SIGTERM", () => { stopping = true; clearInterval(interval); stop(); });
