import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { setTimeout as sleep } from "node:timers/promises";

const staging = process.env.ATELIER_STAGING_ACCEPTANCE === "true";
if (staging) assert.equal(process.getuid?.(), 0);
else {
  assert.equal(process.env.CI, "true");
  assert.equal(process.env.GITHUB_ACTIONS, "true");
}
const domain = "atlier.akmaofficial.ir";
const baseUrl = staging ? "https://" + domain : "http://127.0.0.1:" + process.env.CI_GATEWAY_PORT;
const request = (path, method = "GET", data, cookie) => new Promise((resolve, reject) => {
  const body = data ? JSON.stringify(data) : undefined;
  const headers = { host: domain, origin: "https://" + domain, ...(cookie ? { cookie } : {}),
    ...(body ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) } : {}) };
  const req = (staging ? httpsRequest : httpRequest)(baseUrl + path, { method, headers, signal: AbortSignal.timeout(125000) }, response => {
    const chunks = [];
    response.on("data", chunk => chunks.push(chunk));
    response.on("error", reject);
    response.on("end", () => {
      const collected = new Headers();
      for (let i = 0; i < response.rawHeaders.length; i += 2) collected.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
      resolve(new Response(Buffer.concat(chunks), { status: response.statusCode, headers: collected }));
    });
  });
  req.on("error", reject);
  req.end(body);
});
const signedCookie = (response, name) => {
  const entry = response.headers.getSetCookie().find(value => value.startsWith(name + "="));
  assert(entry?.includes("Secure") && entry.includes("HttpOnly"), "Expected the scoped secure session cookie.");
  return entry.split(";")[0];
};
async function success(response, operation) {
  assert(response.ok, operation + " failed with HTTP " + response.status);
  return response.json();
}
const admin = await request("/api/platform/session", "POST", { username: staging ? "atelier-staging-acceptance" : "fixture-platform", password: process.env.CI_PLATFORM_PASSWORD });
assert.equal(admin.status, 200);
const platform = signedCookie(admin, "hekmat_platform_session");
const base = "/api/platform/provision-requests";
const jobs = async () => (await success(await request(base, "GET", undefined, platform), "Lifecycle status")).requests;
async function waitFor(status, ids) {
  for (let attempt = 0; attempt < 75; attempt++) {
    const current = await jobs();
    assert(!current.some(j => j.status === "FAILED"), "An Atelier job entered a failed state.");
    if (ids.every(id => current.some(job => job.id === id && job.status === status))) return;
    await sleep(2000);
  }
  assert.fail("Timed out waiting for " + status);
}
async function checkPlatformGemini() {
  if (staging) return;
  const current = await jobs();
  for (const id of ids) {
    const job = current.find(row => row.id === id);
    assert.equal(job?.gemini, "unverified", "Expected a configured runtime before any Gemini request");
  }
}

function checkGemini() {
  if (!staging) execFileSync("sudo", [process.execPath, "scripts/atelier-gemini-check.mjs", "--runtimes"], {stdio:"inherit"});
}
const ids = ["drill-alpha", "drill-beta"];
const password = randomBytes(22).toString("hex");
for (const id of ids) {
  const payload = { id, label: id };
  await success(await request(base, "POST", payload, platform), "Create workspace");
  await success(await request(base, "POST", payload, platform), "Replay workspace creation");
}
assert.equal((await request(base, "POST", { id: "drill-over-cap", label: "excess" }, platform)).status, 409);
await waitFor("DATABASE_READY", ids);
const accountPath = id => "/api/platform/accounts?atelier=" + id;
for (const id of ids) {
  await success(await request(accountPath(id), "POST", { name: "مدیر آزمایشی", mobile: "09000000111", username: "manager", password }, platform), "Initialize workspace manager");
}
await waitFor("ACTIVE", ids);
checkGemini();
await checkPlatformGemini();
const login = (id, password) => request("/api/auth/employee-login", "POST", { username: id, password });
const alpha = signedCookie(await login("drill-alpha:manager", password), "__Host-hekmat_atelier_route");
const beta = signedCookie(await login("drill-beta:manager", password), "__Host-hekmat_atelier_route");
assert.notEqual(alpha, beta);
assert.equal((await login("no-workspace:manager", password)).status, 401);
if (staging) await success(await request("/api/platform/accounts?atelier=legacy", "GET", undefined, platform), "Read legacy account registry");
else assert.equal((await login("fixture-legacy", process.env.CI_LEGACY_PASSWORD)).status, 200);
const cookies = [alpha, beta];
if (!staging) {
  const legacy = signedCookie(await login("fixture-legacy", process.env.CI_LEGACY_PASSWORD), "employee_session");
  const settingsPath = "/api/atelier/settings";
  const templatePath = settingsPath + "/official-template";
  const contractPath = "/api/atelier/contracts";
  const actors = [legacy, alpha, beta];
  const serialStarts = ["0017", "0027", "0037"];
  for (const [index, actorCookie] of actors.entries()) {
    const { config } = await success(await request(settingsPath, "GET", undefined, actorCookie), "Read independent official settings");
    await success(await request(settingsPath, "PUT", { config: {
      ...config, contract: { ...config?.contract, officialStart: serialStarts[index], officialEnd: String(Number(serialStarts[index])+2).padStart(4, "0") },
      identity: { ...config?.identity, officialLicense: "" },
    } }, actorCookie), "Save independent official serial settings");
  }
  for (const [index, actorCookie] of actors.entries()) {
    const readiness = await success(await request(templatePath, "GET", undefined, actorCookie), "Read tenant template readiness");
    assert.equal(readiness.range?.start, serialStarts[index]);
    assert.notEqual(readiness.ready, true, "No approved template was installed in this fixture.");
  }
  const { projectTypes } = await success(await request(settingsPath, "GET", undefined, alpha), "Read fixture project types");
  const projectTypeId = projectTypes.find(type => type.code === "wedding")?.id;
  assert.ok(projectTypeId);
  const { contract } = await success(await request(contractPath, "POST", {
    idempotencyKey: randomBytes(16).toString("hex"), projectTypeId, customerName: "مشتری آزمایشی مستقل", mobile: "09000000277",
    contractDate: "2035-06-01T10:00:00Z", programDate: "2035-06-20T08:30:00Z",
    executionLocation: "تالار نمونه", items: [{ title: "عکاسی", notes: "افزوده‌شده از نقره‌ای", unitPrice: 10000000 }],
  }, alpha), "Create draft in independent atelier");
  const phonesPath = "/api/atelier/customers/phones";
  const filters = { phone:"۰۹۰۰۰۰۰۰۲۷۷", category:"draft", service:"عکاسی", pack:"نقره‌ای", basis:"event",
    period:"custom", from:"1414/01/01", to:"1414/12/29" };
  const preview = await success(await request(phonesPath, "POST", {action:"preview",filters}, alpha), "Preview scoped phones");
  assert.equal(preview.counts.exported, 1);
  const download = {action:"download",filters,revision:preview.revision};
  const text = await request(phonesPath,"POST",download,alpha);
  assert.equal(text.status, 200);
  assert.equal(await text.text(), "09000000277");
  for (const outsider of [legacy,beta]) {
    const other = await success(await request(phonesPath,"POST",{action:"preview",filters},outsider), "Independent phone preview");
    assert.equal(other.counts.customers, 0);
    assert.equal((await request(phonesPath,"POST",download,outsider)).status,409);
  }
  console.log("Verified isolated customer exports, combined event and service filters, and denied cross-workspace download.");
  const printPath = contractPath + "/" + contract.id + "/official";
  assert.equal((await request(printPath, "GET", undefined, alpha)).status, 409);
  for (const outsider of [legacy, beta]) {
    assert.equal((await request(printPath, "GET", undefined, outsider)).status, 404);
    assert.equal((await request(printPath, "PUT", { serial: "0028", reason: "آزمون جداسازی" }, outsider)).status, 404);
  }
  console.log("Official serial settings are isolated, drafts cannot print, and other workspaces cannot access or change their official documents.");
}

const staff = await Promise.all(ids.map(async (id, index) => {
  const person = (await success(await request("/api/studio/personnel", "POST",
    { fullName: "منشی آزمایشی", mobile: "09000000222", primaryRole: "secretary" }, cookies[index]), "Create tenant secretary")).personnel;
  await success(await request("/api/atelier/personnel/" + person.id + "/access", "PUT",
    { username: "secretary-" + id, password, permissions: [] }, cookies[index]), "Create secretary login");
  return person;
}));
assert.equal((await request("/api/atelier/personnel/" + staff[1].id + "/access", "GET", undefined, alpha)).status, 404);
const backups = await Promise.all(cookies.map(async (cookie) => {
  const created = await success(await request("/api/backups", "POST", { notes: "synthetic release drill" }, cookie), "Create scoped backup");
  const validation = await success(await request("/api/backups/" + created.backup.id + "/restore/validate", "POST", {}, cookie), "Validate scoped backup");
  assert(validation.validation.backupValid);
  return created.backup;
}));
assert.equal((await request("/api/backups/" + backups[0].id + "/download", "GET", undefined, beta)).status, 404);
assert.equal((await request("/api/backups/" + backups[0].id + "/restore", "POST", { confirmation: "RESTORE" }, beta)).status, 404);
for (let index = 0; index < cookies.length; index++) {
  const restored = await success(await request("/api/backups/" + backups[index].id + "/restore", "POST",
    { confirmation: "RESTORE" }, cookies[index]), "Restore backup to the bound candidate");
  assert.equal(restored.result.targetVerified, true);
  assert.equal(restored.result.switched, false);
}
if (!staging) {
  // Synthetic trust root exists only in this disposable process.
  const {generateKeyPairSync,createPublicKey,sign}=await import("node:crypto");
  const pair=generateKeyPairSync("ed25519");
  const sudo=(...args)=>execFileSync("sudo",args,{stdio:"ignore"});
  sudo("test","!","-e","/etc/hekmat");
  sudo("test","!","-e","/run/hakmat-only");
  sudo("install","-d","-m","755","/etc/hekmat");
  sudo("install","-d","-m","700","/run/hakmat-only");
  execFileSync("sudo",["tee","/run/hakmat-only/password"],{input:randomBytes(48),stdio:["pipe","ignore","ignore"]});
  execFileSync("sudo",["tee","/etc/hekmat/root.pem"],{input:pair.publicKey.export({format:"pem",type:"spki"}),stdio:["pipe","ignore","ignore"]});
  sudo("chmod","644","/etc/hekmat/root.pem");
  const enroll=(id,cert)=>request(base,"PATCH",{id,action:"offline",cert},platform);
  const prints=[], scanDirectories=[];
  let other;
  for(const id of ids){
    const info=await success(await enroll(id),"Enrollment request");
    assert.equal(info.atelier,"ws-"+id);
    prints.push(info.fingerprint);
    assert(!info.pem);
    if(other)assert.equal((await enroll(id,other)).status,409);
    const der=createPublicKey(info.publicPem).export({format:"der",type:"spki"});
    const body=Buffer.concat([Buffer.from("HEKROOT1"+info.atelier),der]);
    other=Buffer.concat([body,sign(null,body,pair.privateKey)]).toString("base64");
    assert((await success(await enroll(id,other),"Enrollment certificate")).issued);
    // Simulate the empty scan cursor, then require real per-tenant backup and recovery.
    const slot=ids.indexOf(id)+1;
    const d="/var/lib/hekmat-atelier-slot-"+slot+"/"+id+"/issued/ws-"+id;
    sudo("install","-d","-m700","-o","hekmat-at-s"+slot,d);
    scanDirectories.push(d);
  }
  const receipts=ids.map((id,index)=>"/var/backups/hekmat-manager/verified-v2/"+id+"-"+prints[index]);
  assert.throws(()=>sudo(process.execPath,"desktop/ops/fleet.mjs","backup"));
  for(const receiptPath of receipts) sudo("test","!","-e",receiptPath);
  for(const d of scanDirectories){
    execFileSync("sudo",["tee",d+"/scan.json"],{input:"{}",stdio:["pipe","ignore","ignore"]});
  }
  assert.throws(()=>sudo(process.execPath,"desktop/ops/fleet.mjs","backup"));
  for(const receiptPath of receipts) sudo("test","!","-e",receiptPath);

  for(const d of scanDirectories){
    execFileSync("sudo",["tee",d+"/scan.json"],{input:"null",stdio:["pipe","ignore","ignore"]});
  }
  sudo(process.execPath,"desktop/ops/fleet.mjs","backup");
  for(const receiptPath of receipts) sudo("test","-s",receiptPath);
  sudo("touch","/etc/hekmat/managers.enabled");
  await sleep(10000);
  await waitFor("ACTIVE",ids);
  const apiPath="/api/atelier/offline";
  const policy=(id,action,auth=platform)=>request(base,"PATCH",{id,action},auth);
  assert.equal((await request(apiPath,"GET",undefined,alpha)).status,403);
  assert((await policy(ids[0],"offline-enable",alpha)).status>=400);
  for(const id of ids){
    const changed=await success(await policy(id,"offline-enable"),"Grant Windows access");
    assert.equal(changed.request.offlineAllowed,true);
    await sleep(10000);
    await waitFor("ACTIVE",ids);
    if(id===ids[0]) assert.equal((await request(apiPath,"GET",undefined,beta)).status,403);
  }
  let downloads;
  for(const [index,id] of ids.entries()){
    const api="/api/atelier/offline";
    const meta=await success(await request(api,"GET",undefined,cookies[index]),"Offline options");
    assert.equal(meta.downloads.length,1);
    downloads ||= meta.downloads;
    assert.deepEqual(downloads,meta.downloads);
    const url=meta.downloads[0].url;
    assert.equal(url,api+"/download?edition=Windows10-11-x64");
    const shared=await request(url,"GET",undefined,cookies[index]);
    assert.equal(shared.status,200);
    assert.equal(await shared.text(),"HEKMAT CI synthetic installer fixture");
    const payload={modules:["customers"],password,pdfs:false};
    const pkg=await request(api,"POST",payload,cookies[index]);
    assert.equal(pkg.status,200);
    const bytes=Buffer.from(await pkg.arrayBuffer());
    assert.equal(bytes.subarray(9,1+bytes[0]-108).toString(),"ws-"+id);
    const recordsOnly=await request(api,"POST",{
      modules:["customers","contracts","finance"],password,pdfs:false,structured:true,
    },cookies[index]);
    assert.equal(recordsOnly.status,200,"Document unavailability must preserve the records package");
    const coverage=JSON.parse(recordsOnly.headers.get("X-Official-Document-Coverage"));
    assert.equal(coverage.included,0);
    const recordsBytes=Buffer.from(await recordsOnly.arrayBuffer());
    assert.equal(recordsBytes.subarray(9,1+recordsBytes[0]-108).toString(),"ws-"+id);
    const sec=signedCookie(await login(id+":secretary-"+id,password),"__Host-hekmat_atelier_route");
    assert.equal((await request("/api/atelier/customers/phones","POST",{action:"preview",filters:{}},sec)).status,403);
    assert.equal((await request(url,"GET",undefined,sec)).status,404);
    assert.equal((await request(api,"POST",payload,sec)).status,403);
    assert.equal((await request(api,"GET",undefined,platform)).status,403);
  }
  const receipt="/var/backups/hekmat-manager/verified-v2/"+ids[0]+"-"+prints[0];
  const unchanged=()=>execFileSync("sudo",["sha256sum",receipt],{encoding:"utf8"});
  const before=unchanged();
  sudo("mv","/run/hakmat-only/password","/run/hakmat-only/locked");
  try{
    assert.throws(()=>sudo(process.execPath,"desktop/ops/fleet.mjs","backup"));
    assert.equal(unchanged(),before);
  }finally{sudo("mv","/run/hakmat-only/locked","/run/hakmat-only/password");}
  sudo("touch","-d","37 hours ago",receipt);
  assert.equal((await request(apiPath,"GET",undefined,alpha)).status,403);
  assert.equal((await request(apiPath,"GET",undefined,beta)).status,200);
  sudo(process.execPath,"desktop/ops/fleet.mjs","backup");
  await sleep(10000);
  await waitFor("ACTIVE",ids);
  assert.equal((await request(apiPath,"GET",undefined,alpha)).status,200);
  await success(await policy(ids[1],"offline-disable"),"Revoke Windows access");
  assert.equal((await request(apiPath,"GET",undefined,beta)).status,403);
  assert.equal((await request(apiPath,"GET",undefined,alpha)).status,200);
  await sleep(10000);
  await waitFor("ACTIVE",ids);
}
const lists = await Promise.all(ids.map(async id => success(await request(accountPath(id), "GET", undefined, platform), "List scoped workspace accounts")));
for (let index = 0; index < lists.length; index++) {
  assert.deepEqual(lists[index].accounts.map(account => account.username).sort(), ["manager", "secretary-" + ids[index]]);
}
const account = lists[0].accounts.find(account => account.username === "manager").id;
const patch = { username: "manager-renamed", password: randomBytes(22).toString("hex") };
assert.equal((await request(accountPath(ids[1]) + "&account=" + account, "PATCH", patch, platform)).status, 404);
await success(await request(accountPath(ids[0]) + "&account=" + account, "PATCH", patch, platform), "Edit workspace account");
if(!staging) assert.equal((await request("/api/atelier/offline","GET",undefined,alpha)).status,403);
assert.equal((await login("drill-alpha:manager", password)).status, 401);
assert([401, 403].includes((await request("/api/backups", "GET", undefined, alpha)).status));
assert.equal((await login("drill-alpha:manager-renamed", patch.password)).status, 200);
await success(await request(base, "PATCH", { id: ids[1], action: "suspend" }, platform), "Suspend workspace");
assert.equal((await login("drill-beta:manager", password)).status, 401);
await success(await request(base, "PATCH", { id: ids[1], action: "activate" }, platform), "Resume workspace");
await waitFor("ACTIVE", ids);
const systemctl = (args, stdio = "ignore") => execFileSync(staging ? "systemctl" : "sudo", staging ? args : ["systemctl", ...args], { stdio });
systemctl(["restart", "hekmat-atelier-operator.service", "hekmat-atelier-runtime@2.service"]);
await waitFor("ACTIVE", ids);
checkGemini();
await checkPlatformGemini();
assert.equal((await login("drill-beta:manager", password)).status, 200);
assert.equal((await login("drill-alpha:manager-renamed", patch.password)).status, 200);
if (staging) {
  // Probe representative authenticated read paths concurrently on the two services.
  const current = [signedCookie(await login("drill-alpha:manager-renamed", patch.password), "__Host-hekmat_atelier_route"),
    signedCookie(await login("drill-beta:manager", password), "__Host-hekmat_atelier_route")];
  const before = Date.now();
  for (let round = 0; round < 3; round++) {
    await Promise.all(current.flatMap(cookie => [
      "/api/atelier/contracts", "/api/atelier/customers", "/api/atelier/finance", "/api/atelier/reservations",
    ].map(async path => {
      await success(await request(path, "GET", undefined, cookie), "Concurrent authenticated workspace read");
    })));
  }
  console.log("concurrent workspace read duration ms=" + (Date.now() - before));
  systemctl(["show", "hekmat-atelier-runtime@1.service", "hekmat-atelier-runtime@2.service", "-p", "CPUUsageNSec", "-p", "MemoryCurrent"], "inherit");
}
if (!staging) {
  const geminiFixture = (...args) => execFileSync("sudo", [
    process.execPath, "scripts/atelier-gemini-check.mjs", ...args,
  ], { stdio: "ignore" });
  const restartTenantRuntimes = () => systemctl(["restart", "hekmat-atelier-runtime@1.service", "hekmat-atelier-runtime@2.service"]);
  const awaitCredentials = async (...mode) => {
    for (let attempt = 0; attempt < 30; attempt++) {
      try { geminiFixture("--runtimes", ...mode); return; }
      catch { await sleep(1000); }
    }
    throw new Error("Tenant processes did not receive the expected fixture credential.");
  };
  geminiFixture("--rotate-fixture");
  try {
    restartTenantRuntimes();
    await waitFor("ACTIVE", ids);
    await awaitCredentials("--rotated-fixture");
  } finally {
    geminiFixture("--restore-fixture");
    restartTenantRuntimes();
  }
  await waitFor("ACTIVE", ids);
  await awaitCredentials();
  await checkPlatformGemini();
  console.log("Both tenant runtimes received the rotated and restored synthetic credentials.");

  const username = "drill-alpha:manager-renamed";
  const oldAlpha = signedCookie(await login(username, patch.password), "__Host-hekmat_atelier_route");
  const oldAlphaSecond = signedCookie(await login(username, patch.password), "__Host-hekmat_atelier_route");
  const liveBeta = signedCookie(await login("drill-beta:manager", password), "__Host-hekmat_atelier_route");
  const selfServicePassword = randomBytes(22).toString("hex");
  const passwordResponse = await request("/api/auth/manager-password", "POST", {
    currentPassword: patch.password, newPassword: selfServicePassword, confirmation: selfServicePassword,
  }, oldAlpha);
  assert.equal(passwordResponse.status, 200, "Synthetic routed password change");
  assert(passwordResponse.headers.getSetCookie().some(value => value.startsWith("__Host-hekmat_atelier_route=;")));
  const self = "/api/auth/employee-me";
  assert.equal((await request(self, "GET", undefined, oldAlphaSecond)).status, 401);
  assert.equal((await request(self, "GET", undefined, liveBeta)).status, 200);
  systemctl(["restart", "hekmat-atelier-runtime@1.service"]);
  await waitFor("ACTIVE", ids);
  let alphaReady = false;
  for (let attempt = 0; attempt < 30 && !alphaReady; attempt++) {
    alphaReady = (await request("/api/health", "GET", undefined, oldAlpha)).ok;
    if (!alphaReady) await sleep(1000);
  }
  assert(alphaReady, "Synthetic alpha service did not become ready after restart.");
  assert.equal((await login(username, patch.password)).status, 401);
  assert.equal((await login(username, selfServicePassword)).status, 200);
  assert.equal((await request(self, "GET", undefined, oldAlpha)).status, 401);
  assert.equal((await request(self, "GET", undefined, liveBeta)).status, 200);

  const attemptWindowStart = performance.now();
  const concurrentFailures = await Promise.all(Array.from({ length: 5 }, async () => {
    const start = performance.now();
    const response = await login(username, "synthetic-incorrect-password");
    return { status: response.status, durationMs: Math.round(performance.now() - start) };
  }));
  const attemptWindowMs = Math.round(performance.now() - attemptWindowStart);
  assert(concurrentFailures.every(attempt => attempt.status === 401), "All five fixture attempts must fail authentication.");
  assert.equal((await login(username, selfServicePassword)).status, 429, "Parallel failures must still count toward the limit.");
  assert.equal((await request(self, "GET", undefined, liveBeta)).status, 200);
  console.log("ATELIER_PARALLEL_AUTH_RESOURCE", JSON.stringify({
    attempts: concurrentFailures.length,
    wallMs: attemptWindowMs,
    responseMs: concurrentFailures.map(attempt => attempt.durationMs),
  }));

  systemctl(["stop", "hekmat-atelier-operator.socket", "hekmat-atelier-operator.service"]);
  try {
    assert.equal((await request("/platform")).status, 200);
  } finally { systemctl(["start", "hekmat-atelier-operator.socket"]); }
}
console.log("Central panel API, two isolated production runtimes, same-domain sign-in, personnel, backup/restore, edit, suspension and restart passed.");
