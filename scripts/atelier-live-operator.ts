import {grantPath,accessState} from "../src/lib/offlineGrant";
import { enrollment, attest } from "./tenant-enrollment";
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath, rename, rm, statfs, unlink } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { freemem } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { provisionRestoreDestination } from "./atelier-restore-destination";
import { liveWorkspaceId, readControlBody, runtimeGeminiState, type LiveAtelier, type LiveStatus, type RuntimeGeminiState } from "../src/lib/atelierLiveProvision";
import { assertPrivateDirectory, checkedOperatorUrl, readPrivateManifest } from "../src/lib/atelierProvisioning";
import { parseQueuedAtelier } from "../src/lib/atelierProvisionQueue";
import { parseAccountPatch, parseInitialAdmin, PlatformError, UUID, type PlatformConfig } from "../src/lib/platformAccounts";
import { editWorkspaceAccount, initializeWorkspaceAdmin, listWorkspaceAccounts, workspaceManagerReady } from "../src/services/platformWorkspaceAccounts";

const exec = promisify(execFile);
const root = "/var/lib/hekmat-atelier-live";
const state = join(root, "state");
const routeFile = join(root, "routes", "active.json");
const slots = [1, 2] as const;
type Slot = typeof slots[number];
type Event = { status: LiveStatus; at: string };
type Job = LiveAtelier & { slot: Slot; generation: string; history: Event[] };
const jobs = new Map<string, Job>();
const locks = new Set<string>();
const desktop = new Map<string,Pick<LiveAtelier,"desktop"|"approval"|"offlineAllowed"|"offlineReason">>();
const running = new Set<string>();
const geminiByWorkspace = new Map<string, RuntimeGeminiState>();
const checked = new Map<string,number>();
async function prepareDesktop(job:Job,cert?:string,request=false){
  const dir=join(state,"instances",job.id,"offline");
  const info=await enrollment(state,job.id,"/etc/hekmat/root.pem",cert);
  if(!info.issued){
    desktop.set(job.id,{desktop:"review",approval:true});
    return attest(state,info,job.label);
  }
  const stamp=await lstat(join(dir,"tenant.cert"));
  const file=join(root,"slots",String(job.slot),"offline.json");
  const record={since:stamp.mtime.toISOString(),id:job.id,fingerprint:info.fingerprint,
    pem:await readFile(join(dir,"sign.pem"),"utf8"),cert:(await readFile(join(dir,"tenant.cert"))).toString("base64")};
  const prior=await readFile(file,"utf8").catch(e=>{if(e.code!=="ENOENT")throw e;return ""});
  if(!prior||JSON.stringify(JSON.parse(prior))!==JSON.stringify(record)){
    if(prior)throw Error("conflicting slot identity");
    await writeAtomic(file,record,0o640);
    console.info("atelier.offline.enrolled",job.id,info.fingerprint,record.since);
  }
  const access=await accessState({id:job.id,slot:job.slot,generation:job.generation,fingerprint:info.fingerprint},process.getuid!());
  const status=access==="off"?"off":access==="ready"&&running.has(job.id)?"ready":
    access!=="blocked"&&Date.now()-stamp.mtimeMs<15*60000?"preparing":"review";
  desktop.set(job.id,{desktop:status,offlineAllowed:access!=="off",
    offlineReason:access==="backup"?"در انتظار تأیید پشتیبان خودکار":access==="blocked"?"توقف اضطراری سرور":
      access==="ready"&&!running.has(job.id)?"در انتظار بررسی نصاب و اجرای برنامه":undefined});
  if(request)console.info("atelier.offline.checked",job.id,info.fingerprint);
  return info;
}
let connections = 0;

function port(slot: Slot) {
  const value = Number(process.env["ATELIER_SLOT_" + slot + "_PORT"]);
  if (!Number.isInteger(value) || value < 1024 || value > 65535) throw new Error("Invalid Atelier runtime slot.");
  return value;
}

function slotSpec(slot: Slot) { return join(root, "slots", String(slot), "workspace.json"); }

async function writeAtomic(file: string, value: unknown, mode: number) {
  const tmp = file + ".tmp-" + randomBytes(16).toString("hex");
  try {
    const fd = await open(tmp, "wx", mode);
    try {
      await fd.chmod(mode);
      await fd.writeFile(JSON.stringify(value) + "\n");
      await fd.sync();
    } finally { await fd.close(); }
    await rename(tmp, file);
    const dir = await open(join(file, ".."), constants.O_RDONLY);
    try { await dir.sync(); } finally { await dir.close(); }
  } finally { await rm(tmp, { force: true }); }
}

function jobFile(id: string) { return join(state, id + ".json"); }

async function save(job: Job, status: LiveStatus, error?: string) {
  const next = { ...job, status, error, history: [...job.history, { status, at: new Date().toISOString() }].slice(-50) };
  await writeAtomic(jobFile(job.id), next, 0o600);
  jobs.set(next.id, next);
  console.info("atelier.lifecycle", JSON.stringify({ id: job.id, previous: job.status, status }));
  return next;
}

async function releaseSlot(slot: Slot) {
  for (const job of jobs.values()) {
    if (job.slot === slot) geminiByWorkspace.delete(job.id);
  }
  await rm(grantPath(slot),{force:true});
  await unlink(slotSpec(slot)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

let publication = Promise.resolve();
function updateRoutes() {
  const publish = publication.catch(() => undefined).then(() => {
    const wanted = [...jobs.values()].filter(job => job.status === "ACTIVE")
      .map(job => ({ id: job.id, port: port(job.slot), generation: job.generation }));
    return writeAtomic(routeFile, wanted, 0o644);
  });
  publication = publish;
  return publish;
}

function view({ id, label, status, error }: Job): LiveAtelier {
  return { id, label, status, ...(error ? { error } : {}),
    ...(["STARTING", "VERIFYING", "ACTIVE"].includes(status) ? { gemini: geminiByWorkspace.get(id) ?? "runtime_unavailable" } : {}),
    ...(status==="ACTIVE"?desktop.get(id)??{desktop:"preparing" as const}:{desktop:status==="FAILED"?"review" as const:status==="SUSPENDED"?"off" as const:"preparing" as const}) };
}

async function configuration(job: Job): Promise<PlatformConfig> {
  const provisioned = await readPrivateManifest(join(state, "instances", job.id, "provisioned.json"));
  const connection = new URL(provisioned.databaseUrl);
  const control = checkedOperatorUrl(process.env.ATELIER_PROVISION_OPERATOR_URL || "");
  const part = job.id.replaceAll("-", "_");
  if (provisioned.id !== job.id || provisioned.label !== job.label || provisioned.port !== port(job.slot) ||
      provisioned.database !== "hekmat_atelier_" + part || provisioned.role !== "hekmat_role_" + part ||
      connection.host !== control.host || connection.pathname !== "/" + provisioned.database || connection.username !== provisioned.role ||
      connection.hash || connection.search || !/^[a-f0-9]{64}$/.test(connection.password)) throw new Error("Workspace manifest identity mismatch.");
  return {
    admin: "platform", passwordHash: "", sessionSecret: "", ssl: false,
    workspaces: [{ id: job.id, label: job.label, databaseUrl: provisioned.databaseUrl, database: provisioned.database, role: provisioned.role }],
  };
}

async function checkReady(job: Job) {
  geminiByWorkspace.delete(job.id);
  try {
    const origin = "http://127.0.0.1:" + port(job.slot);
    const options = { signal: AbortSignal.timeout(2000), redirect: "error" as const };
    const identity = await fetch(origin + "/api/internal/workspace-identity", { ...options, headers: { "x-hekmat-health": "gemini" } });
    if (!identity.ok || !identity.headers.get("content-type")?.startsWith("text/plain") || await identity.text() !== job.id) return false;
    geminiByWorkspace.set(job.id, runtimeGeminiState(identity.headers.get("x-hekmat-gemini")));
    if(identity.headers.get("x-hekmat-desktop")==="ready")running.add(job.id);else running.delete(job.id);
    const ready = await fetch(origin + "/api/readiness", options);
    const health = await ready.json();
    return (ready.ok && health.status === "ready") || (job.status === "ACTIVE" && ready.status === 503 && health.reason === "maintenance");
  } catch { return false; }
}

const booted = new Map<string, number>();
async function advance(job: Job) {
  if (job.status === "PROVISIONING" || job.status === "REQUESTED") {
    const space = await statfs(state);
    if (Number(space.bavail) * Number(space.bsize) < 2 * 1024 ** 3) throw new PlatformError(503, "فضای ذخیره‌سازی برای آتلیه کافی نیست.");
    if (job.status !== "PROVISIONING") job = await save(job, "PROVISIONING");
    await exec(process.execPath, ["--import", "tsx", "scripts/atelier-provision.ts", job.id, job.label, String(port(job.slot))], {
      env: { ...process.env, ATELIER_PROVISION_STATE: join(state, "instances") }, timeout: 125000,
    });
    await configuration(job);
    await save(job, "DATABASE_READY");
    return;
  }
  if (job.status === "DATABASE_READY") {
    if (await workspaceManagerReady(await configuration(job), job.id)) await save(job, "MANAGER_READY");
    return;
  }
  if (job.status === "MANAGER_READY") {
    const provisioned = await readPrivateManifest(join(state, "instances", job.id, "provisioned.json"));
    const cfg = await configuration(job);
    if (freemem() < 192 * 1024 ** 2) throw new PlatformError(503, "حافظهٔ آزاد برای راه‌اندازی آتلیه کافی نیست.");
    const restoreUrl = await provisionRestoreDestination(provisioned);
    await writeAtomic(slotSpec(job.slot), {
      id: job.id, generation: job.generation, databaseUrl: cfg.workspaces[0].databaseUrl, restoreUrl, authSecret: provisioned.environment.AUTH_SECRET,
    }, 0o640);
    booted.set(job.id, Date.now());
    await save(job, "STARTING");
    return;
  }
  if (job.status === "STARTING" || job.status === "VERIFYING" || job.status === "ACTIVE") {
    if (await checkReady(job)) {
      if (job.status !== "ACTIVE") {
        await save(job, "VERIFYING");
        await save(job, "ACTIVE");
        booted.delete(job.id);
      }
    } else {
      if (job.status === "ACTIVE") {
        await save(job, "STARTING");
        booted.set(job.id, Date.now());
        return;
      }
      const since = booted.get(job.id) ?? Date.now();
      booted.set(job.id, since);
      if (Date.now() - since > 90000) throw new PlatformError(503, "برنامهٔ آتلیه در زمان تعیین‌شده آماده نشد.");
    }
  }
}

async function withJobLock<T>(id: string, work: () => Promise<T>) {
  if (locks.has(id)) throw new PlatformError(409, "عملیات دیگری برای این آتلیه در جریان است.");
  locks.add(id);
  try { return await work(); } finally { locks.delete(id); }
}

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    for (const [id, job] of jobs) {
      if (locks.has(id) || job.status === "FAILED" || job.status === "SUSPENDED") continue;
      await withJobLock(id, async () => {
        try {
          await advance(job);
          if(jobs.get(id)?.status==="ACTIVE" && Date.now()-(checked.get(id)??0)>15000){
            checked.set(id,Date.now());
            try {await prepareDesktop(job)}
            catch {desktop.set(id,{desktop:"review"});}
          }
        } catch (error) {
          if (job.status === "DATABASE_READY") {
            console.warn("atelier.lifecycle.manager_probe_failed", id);
            return;
          }
          await save(jobs.get(id)!, "FAILED", error instanceof PlatformError ? error.message : "راه‌اندازی آتلیه متوقف شد. می‌توانید دوباره تلاش کنید.");
          await releaseSlot(job.slot);
        }
      });
      await updateRoutes();
    }
  } finally { ticking = false; }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PlatformError(400, "درخواست معتبر نیست.");
  return value as Record<string, unknown>;
}

let accepting = false;
async function create(body: Record<string, unknown>) {
  if (accepting) throw new PlatformError(409, "درخواست ساخت دیگری در جریان است.");
  accepting = true;
  try {
    let input;
    try { input = parseQueuedAtelier(body); } catch { throw new PlatformError(400, "نام آتلیه یا شناسهٔ لاتین معتبر نیست."); }
    if (!liveWorkspaceId(input.id)) throw new PlatformError(400, "این شناسه برای سامانه رزرو شده است.");
    const existing = jobs.get(input.id);
    if (existing) {
      if (existing.label === input.label) return { request: view(existing) };
      throw new PlatformError(409, "این شناسه از قبل ثبت شده است.");
    }
    const slot = slots.find(candidate => ![...jobs.values()].some(job => job.slot === candidate));
    if (!slot) throw new PlatformError(409, "ظرفیت راه‌اندازی فعلاً تکمیل است.");
    const job = await save({ ...input, slot, generation: randomBytes(16).toString("hex"), status: "REQUESTED", history: [] }, "REQUESTED");
    return { request: view(job) };
  } finally { accepting = false; }
}

async function operation(url: string | undefined, body: Record<string, unknown>) {
  if (url === "/list") return { requests: [...jobs.values()].map(view) };
  if (url === "/create") return create(body);

  const id = body.id;
  const job = typeof id === "string" && liveWorkspaceId(id) ? jobs.get(id) : undefined;
  if (!job) throw new PlatformError(404, "آتلیه یافت نشد.");
  if (url === "/audit") return { history: job.history };
  if (url === "/accounts") return listWorkspaceAccounts(await configuration(job), job.id);
  // A routine readiness probe briefly owns the same lock. Wait within the
  // request deadline, then reject a lifecycle transition instead of using stale state.
  if(url==="/offline" || url==="/offline-enable" || url==="/offline-disable"){
    for(let i=0;i<80 && locks.has(job.id);i++)
      await new Promise<void>(resolve=>setTimeout(resolve,25));
    if(jobs.get(job.id)!==job || job.status!=="ACTIVE")
      throw new PlatformError(409,"وضعیت آتلیه تغییر کرد. صفحه را تازه‌سازی کنید.");
  }
  return withJobLock(job.id, async () => {
    if (url === "/offline-enable" || url === "/offline-disable") {
      if(job.status!=="ACTIVE")throw new PlatformError(409,"آتلیه باید فعال باشد.");
      const path=grantPath(job.slot);
      if(url==="/offline-enable"){
        await configuration(job);
        const info=await prepareDesktop(job);
        if(!("issued" in info) || !info.issued)throw new PlatformError(409,"ابتدا گواهی آتلیه را تأیید کنید.");
        await writeAtomic(path,{id,slot:job.slot,generation:job.generation,fingerprint:info.fingerprint},0o640);
        console.info("atelier.offline.enabled",job.id,job.generation);
        await prepareDesktop(job);
      }else{
        await rm(path,{force:true});
        console.info("atelier.offline.disabled",job.id,job.generation);
        desktop.set(job.id,{desktop:"off",offlineAllowed:false});
      }
      return {request:view(job)};
    }
    if (url === "/offline") {
      if (jobs.get(job.id)?.status !== "ACTIVE" || (body.cert !== undefined && typeof body.cert !== "string"))
        throw new PlatformError(409, "آتلیه باید فعال باشد.");
      await configuration(job);
      try {
        return await prepareDesktop(job,body.cert as string|undefined,true);
      } catch { throw new PlatformError(409, "ریشه، کلید یا گواهی آتلیه معتبر نیست."); }
    }
    if (url === "/manager") {
      if (job.status !== "DATABASE_READY") throw new PlatformError(409, "ثبت مدیر اولیه در وضعیت فعلی مجاز نیست.");
      const cfg = await configuration(job);
      const account = await initializeWorkspaceAdmin(cfg, job.id, parseInitialAdmin(body.input));
      await save(job, "MANAGER_READY");
      return { account };
    }
    if (url === "/account-edit") {
      if (typeof body.account !== "string" || !UUID.test(body.account)) throw new PlatformError(400, "شناسهٔ حساب معتبر نیست.");
      return { account: await editWorkspaceAccount(await configuration(job), job.id, body.account, parseAccountPatch(body.patch)) };
    }
    if (url === "/suspend" && job.status === "ACTIVE") {
      await save({ ...job, generation: randomBytes(16).toString("hex") }, "SUSPENDED");
      await updateRoutes();
      await releaseSlot(job.slot);
      return { request: view(jobs.get(job.id)!) };
    }
    if ((url === "/retry" && job.status === "FAILED") || (url === "/activate" && job.status === "SUSPENDED")) {
      const status = url === "/retry" ? "REQUESTED" : "MANAGER_READY";
      // A prepared database may contain business data. Read its immutable binding and manager instead of reinitializing it.
      const current = await configuration(job).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      const next = current ? (await workspaceManagerReady(current, job.id) ? "MANAGER_READY" : "DATABASE_READY") : status;
      return { request: view(await save({ ...job, generation: randomBytes(16).toString("hex") }, next)) };
    }
    throw new PlatformError(409, "این عملیات در وضعیت فعلی آتلیه مجاز نیست.");
  });
}

async function loadState() {
  if (!process.getuid || process.getuid() === 0 || process.env.ATELIER_PROVISION_SCOPE !== "dedicated" ||
      Number(process.env.LISTEN_PID) !== process.pid || process.env.LISTEN_FDS !== "1" || port(1) === port(2)) {
    throw new Error("Dedicated systemd socket activation is required.");
  }
  await Promise.all([assertPrivateDirectory(state), assertPrivateDirectory(join(state, "instances"))]);
  for (const path of [join(root, "routes"), ...slots.map(slot => join(root, "slots", String(slot)))]) {
    const stat = await lstat(path);
    if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o022) || await realpath(path) !== path) {
      throw new Error("Invalid service-state directory.");
    }
  }
  for (const name of await readdir(state)) {
    if (!name.endsWith(".json")) continue;
    const fd = await open(join(state, name), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 16384) throw new Error("Invalid job journal.");
      const job = JSON.parse(await fd.readFile("utf8")) as Job;
      if (!liveWorkspaceId(job.id) || name !== job.id + ".json" || !slots.includes(job.slot) ||
          [...jobs.values()].some(other => other.slot === job.slot) || !/^[a-f0-9]{32}$/.test(job.generation)) throw new Error("Conflicting job journal.");
      // On restart, re-verify the bound runtime before exposing the route again.
      jobs.set(job.id, job);
      if (["ACTIVE", "STARTING", "VERIFYING"].includes(job.status)) await save(job, "MANAGER_READY");
      if (["FAILED", "SUSPENDED"].includes(job.status)) await releaseSlot(job.slot);
    } finally { await fd.close(); }
  }
  await updateRoutes();
}

function control(req: IncomingMessage) {
  if (req.method !== "POST" || req.headers["content-type"] !== "application/json" || req.headers["transfer-encoding"] ||
      Number(req.headers["content-length"]) > 16384) throw new PlatformError(400, "درخواست سرویس معتبر نیست.");
  return readControlBody(req).then(value => operation(req.url, object(value)));
}

async function main() {
  await loadState();
  const server = createServer({ headersTimeout: 5000, requestTimeout: 10000, maxHeaderSize: 4096 }, (req, res) => {
    if (connections >= 5) { res.writeHead(503, { Connection: "close" }).end("{}"); return; }
    connections++;
    void Promise.resolve().then(() => control(req)).then(data => {
      res.writeHead(req.url === "/create" ? 202 : 200, { "content-type": "application/json" }).end(JSON.stringify(data));
    }, (error: unknown) => {
      const known = error instanceof PlatformError;
      res.writeHead(known ? error.status : 503, { "content-type": "application/json" })
        .end(JSON.stringify({ error: known ? error.message : "عملیات سرویس آتلیه انجام نشد." }));
    }).finally(() => { connections--; });
  });
  server.listen({ fd: 3 });
  const timer = setInterval(() => { void tick().catch(() => { console.error("Atelier reconciliation failed."); process.exit(1); }); }, 3000);
  process.once("SIGTERM", () => { clearInterval(timer); server.close(); });
}

void main().catch(() => { console.error("Atelier control service failed initial verification."); process.exitCode = 1; });
