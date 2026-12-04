import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

assert.equal(process.env.CI, "true");
assert.equal(process.env.GITHUB_ACTIONS, "true");
const domain = "atlier.akmaofficial.ir";
const local = "http://127.0.0.1:" + process.env.CI_GATEWAY_PORT;
const request = async (path, method = "GET", data, cookie) => {
  const headers = { host: domain, origin: "https://" + domain, ...(cookie ? { cookie } : {}),
    ...(data ? { "content-type": "application/json" } : {}) };
  return fetch(local + path, { method, headers, body: data ? JSON.stringify(data) : undefined, redirect: "manual", signal: AbortSignal.timeout(18000) });
};
const signedCookie = (response, name) => {
  const entry = response.headers.getSetCookie().find(value => value.startsWith(name + "="));
  assert(entry?.includes("Secure") && entry.includes("HttpOnly"), "Expected the scoped secure session cookie.");
  return entry.split(";")[0];
};
async function success(response, operation) {
  assert(response.ok, operation + " failed with HTTP " + response.status);
  return response.json();
}
const admin = await request("/api/platform/session", "POST", { username: "fixture-platform", password: process.env.CI_PLATFORM_PASSWORD });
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
const login = (id, password) => request("/api/auth/employee-login", "POST", { username: id, password });
const alpha = signedCookie(await login("drill-alpha:manager", password), "__Host-hekmat_atelier_route");
const beta = signedCookie(await login("drill-beta:manager", password), "__Host-hekmat_atelier_route");
assert.notEqual(alpha, beta);
assert.equal((await login("no-workspace:manager", password)).status, 401);
assert.equal((await login("fixture-legacy", process.env.CI_LEGACY_PASSWORD)).status, 200);
const lists = await Promise.all(ids.map(async id => success(await request(accountPath(id), "GET", undefined, platform), "List scoped workspace accounts")));
assert.equal(lists[0].accounts.length, 1);
assert.equal(lists[1].accounts.length, 1);
const account = lists[0].accounts[0].id;
const patch = { username: "manager-renamed", password: randomBytes(22).toString("hex") };
assert.equal((await request(accountPath(ids[1]) + "&account=" + account, "PATCH", patch, platform)).status, 404);
await success(await request(accountPath(ids[0]) + "&account=" + account, "PATCH", patch, platform), "Edit workspace account");
assert.equal((await login("drill-alpha:manager", password)).status, 401);
assert.equal((await login("drill-alpha:manager-renamed", patch.password)).status, 200);
await success(await request(base, "PATCH", { id: ids[1], action: "suspend" }, platform), "Suspend workspace");
assert.equal((await login("drill-beta:manager", password)).status, 401);
await success(await request(base, "PATCH", { id: ids[1], action: "activate" }, platform), "Resume workspace");
await waitFor("ACTIVE", ids);
execFileSync("sudo", ["systemctl", "restart", "hekmat-atelier-operator.service", "hekmat-atelier-runtime@2.service"], { stdio: "ignore" });
await waitFor("ACTIVE", ids);
assert.equal((await login("drill-beta:manager", password)).status, 200);
assert.equal((await login("drill-alpha:manager-renamed", patch.password)).status, 200);
console.log("Central panel API, two isolated production runtimes, same-domain sign-in, edit, suspension and restart passed.");
