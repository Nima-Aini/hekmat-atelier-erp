import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { configuredKey, installKey, selectFixtureKey, selectKey } from "./atelier-gemini-credential.mjs";

const [action, mode] = process.argv.slice(2);
const target = "/etc/hekmat-atelier-live/runtime-gemini";
function runtimeKey() {
  const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== 0 || info.nlink !== 1 || (info.mode & 0o777) !== 0o600 || info.size > 256) {
      throw new Error("Untrusted runtime credential");
    }
    return readFileSync(fd, "utf8");
  } finally { closeSync(fd); }
}

if (action === "--rotate-fixture" || action === "--restore-fixture") {
  const original = configuredKey(true);
  const key = action === "--rotate-fixture" ? randomBytes(24).toString("hex") : original;
  installKey(key, target);
} else if (action === "--runtimes") {
  const original = configuredKey(true);
  const expected = mode === "--rotated-fixture" ? runtimeKey() : original;
  if (mode === "--rotated-fixture" && (!/^[a-f0-9]{48}$/.test(expected) || expected === original)) {
    throw new Error("Fixture rotation was not applied");
  }
  for (const slot of [1,2]) {
    const pid = execFileSync("systemctl", ["show", "hekmat-atelier-runtime@" + slot + ".service", "-p", "MainPID", "--value"], {encoding:"utf8"}).trim();
    assert.match(pid, /^[1-9]\d*$/);
    const children = readFileSync("/proc/" + pid + "/task/" + pid + "/children", "utf8").trim().split(/\s+/);
    const passed = children.some(child => {
      if (!/^\d+$/.test(child)) return false;
      const env = readFileSync("/proc/" + child + "/environ", "utf8").split("\0");
      return env.includes("ATELIER_WORKSPACE_ID=" + (slot === 1 ? "drill-alpha" : "drill-beta")) &&
        env.includes("GEMINI_API_KEY=" + expected) &&
        !env.some(line => /^(LEGACY_ONLY_CANARY|CREDENTIALS_DIRECTORY|ATELIER_OPERATOR_UID)=/.test(line));
    });
    if (!passed) throw Error("Tenant credential isolation check failed");
  }
  console.log("Both isolated tenant credentials verified");
} else {
  test("forward only a single literal Gemini value", () => {
    const key = "a".repeat(39);
    for (const quote of ["", "'", '"']) assert.equal(selectKey("OTHER=no\nGEMINI_API_KEY="+quote+key+quote+"\r\n"), key);
    for (const value of ["", "OTHER="+key, "GEMINI_API_KEY=$(id)", "GEMINI_API_KEY="+key+"\nGEMINI_API_KEY="+key,"GEMINI_API_KEY="+key+" EXTRA=bad"])
      assert.throws(() => selectKey(value), /invalid Gemini configuration/);
  });
  test("requires the disposable fixture marker before a rotation can read the legacy value", () => {
    const source = "GEMINI_API_KEY=" + "a".repeat(39);
    assert.throws(() => selectFixtureKey(source), /Disposable credential fixture required/);
    assert.throws(() => selectFixtureKey(source + "\n# LEGACY_ONLY_CANARY=isolated\n"), /Disposable credential fixture required/);
    assert.equal(selectFixtureKey(source + "\nLEGACY_ONLY_CANARY=isolated\n").length, 39);
  });
}
