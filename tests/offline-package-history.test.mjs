import { describe, it, expect } from "vitest";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { seal } from "../src/lib/offlinePackage.ts";
import { Vault } from "../desktop/vault.mjs";

describe("offline package history without PDFs", () => {
  it("keeps an older no-PDF snapshot when importing a newer package", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hekmat-offline-history-"));
    const files = [join(dir, "first.hekmat"), join(dir, "second.hekmat")];
    const password = "Synthetic-offline-passphrase";
    const keys = generateKeyPairSync("ed25519");
    const user = randomUUID();
    const make = (id: string, time: string, name: string) => ({
      version: 1 as const, reader: 1 as const, id, atelier: "demo-atlier",
      atelierName: "آزمایش", user, userName: "مدیر ساختگی", time,
      scope: ["customers" as const], reports: false,
      data: { customers: [{ id: randomUUID(), title: name, mobile: "09000000000" }] },
      pdfs: [],
    });
    try {
      const first = make(randomUUID(), "2026-12-29T00:00:00.000Z", "نسخهٔ اول");
      const second = make(randomUUID(), "2026-12-29T01:00:00.000Z", "نسخهٔ دوم");
      writeFileSync(files[0], await seal(first, password, keys.privateKey));
      writeFileSync(files[1], await seal(second, password, keys.privateKey));
      const protection = {
        encryptStringAsync: async (value: string) => Buffer.from(value),
        decryptStringAsync: async (value: Buffer) => ({ result: value.toString() }),
      };
      const vault = new Vault(join(dir, "vault"), protection, keys.publicKey);
      await vault.init();
      await vault.importFile(files[0], password, password);
      await vault.importFile(files[1], password, password, true, "نسخهٔ دوم");
      expect(vault.active.id).toBe(second.id);
      expect(vault.active.pdfs).toEqual([]);
      expect(vault.archives).toHaveLength(2);
      await vault.select(first.id);
      expect(vault.active.data.customers[0].title).toBe("نسخهٔ اول");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
