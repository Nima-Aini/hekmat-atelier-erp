import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installKey, selectKey } from "../scripts/atelier-gemini-credential.mjs";

describe("isolated Gemini credential handoff", () => {
  it("rotates atomically and preserves the previous credential on rejection", () => {
    const dir = mkdtempSync(join(tmpdir(), "atelier-gemini-handoff-"));
    try {
      const target = join(dir, "runtime-gemini");
      const first = "a".repeat(39);
      const second = "b".repeat(39);

      installKey(first, target, 0);
      assert.equal(readFileSync(target, "utf8"), first);
      assert.equal(statSync(target).mode & 0o777, 0o600);
      assert.deepEqual(readdirSync(dir), ["runtime-gemini"]);

      installKey(second, target, 0);
      assert.equal(readFileSync(target, "utf8"), second);
      assert.deepEqual(readdirSync(dir), ["runtime-gemini"]);

      assert.throws(() => installKey("bad", target, 0), /Unsafe Gemini credential/);
      assert.equal(readFileSync(target, "utf8"), second);
      assert.throws(() => installKey(first, target, 1000), /Unsafe Gemini credential/);

      const source = join(dir, "legacy.env");
      writeFileSync(source, "GEMINI_API_KEY='" + first + "'\n", { mode: 0o600 });
      chmodSync(source, 0o600);
      assert.equal(selectKey(readFileSync(source, "utf8")), first);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
