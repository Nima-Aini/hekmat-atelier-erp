import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { configuredKey, selectKey } from "./atelier-gemini-credential.mjs";

if (process.argv[2] === "--runtimes") {
  const expected = configuredKey();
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
}
