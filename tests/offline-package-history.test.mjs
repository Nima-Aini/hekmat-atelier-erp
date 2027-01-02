import { describe, it, expect } from "vitest";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkSnapshot, digest, seal } from "../src/lib/offlinePackage.ts";
import { renderActiveOfficialDocument } from "../src/lib/offlineOfficialDocument.ts";
import { Vault } from "../desktop/vault.mjs";

describe("offline package history without PDFs", () => {
  it("keeps an older no-PDF snapshot when importing a newer package", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hekmat-offline-history-"));
    const files = [join(dir, "first.hekmat"), join(dir, "second.hekmat")];
    const password = "Synthetic-offline-passphrase";
    const keys = generateKeyPairSync("ed25519");
    const user = randomUUID();
    const make = (id, time, name) => ({
      version: 1, reader: 1, id, atelier: "demo-atlier",
      atelierName: "آزمایش", user, userName: "مدیر ساختگی", time,
      scope: ["customers"], reports: false,
      data: { customers: [{ id: randomUUID(), title: name, mobile: "09000000000" }] },
      pdfs: [],
    });
    try {
      const first = make(randomUUID(), "2026-12-29T00:00:00.000Z", "نسخهٔ اول");
      const second = make(randomUUID(), "2026-12-29T01:00:00.000Z", "نسخهٔ دوم");
      writeFileSync(files[0], await seal(first, password, keys.privateKey));
      writeFileSync(files[1], await seal(second, password, keys.privateKey));
      const protection = {
        encryptStringAsync: async (value) => Buffer.from(value),
        decryptStringAsync: async (value) => ({ result: value.toString() }),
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

function documentFixture() {
  const contractId = randomUUID();
  const revision = randomUUID();
  const time = "2030-01-01T10:00:00.000Z";
  const pages = [128, 129].map(value => {
    const bytes = Buffer.from([255, 216, value, 255, 217]);
    return { sha256: digest(bytes), bytes: bytes.toString("base64") };
  });
  const values = { templateVersion: "fardis-v1", customerName: "نسخهٔ جاری", contractDate: "۱۴۰۸/۱۰/۱۱" };
  const legacy = {
    version: 1, reader: 1, id: randomUUID(), atelier: "demo-atlier",
    atelierName: "آزمایش", user: randomUUID(), userName: "مدیر ساختگی",
    time, scope: ["contracts", "finance"], reports: false,
    data: {
      contracts: [{ id: contractId, date: time, status: "signed", title: "قرارداد ساختگی", serial: "0018" }],
      finance: [{ id: contractId, date: time, kind: "contract", amount: "100", title: "قرارداد ساختگی" }],
    },
    pdfs: [],
  };
  const historical = { contractId, revision, serial: "0017", values: { ...values, customerName: "نسخهٔ تاریخی" } };
  const current = {
    ...legacy, id: randomUUID(), time: "2030-01-02T10:00:00.000Z", reader: 2,
    officialDocuments: {
      template: { version: "fardis-v1", pages },
      documents: [{ contractId, revision: "current", serial: "0018", values }, historical],
    },
  };
  return { legacy, current, contractId };
}

it("keeps a legacy PDF package alongside signed structured history and renders the selected revision without a PDF", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hekmat-structured-history-"));
  const [oldFile, newFile] = [join(dir, "legacy.hekmat"), join(dir, "structured.hekmat")];
  const password = "Synthetic-structured-passphrase";
  const keys = generateKeyPairSync("ed25519");
  const { legacy, current, contractId } = documentFixture();
  const pdf = Buffer.from("%PDF-1.7\nSynthetic fixture\n%%EOF");
  legacy.pdfs = [{ kind: "official", id: contractId, bytes: pdf.toString("base64"), sha256: digest(pdf) }];
  try {
    writeFileSync(oldFile, await seal(legacy, password, keys.privateKey));
    writeFileSync(newFile, await seal(current, password, keys.privateKey));
    const protection = {
      encryptStringAsync: async value => Buffer.from(value),
      decryptStringAsync: async value => ({ result: value.toString() }),
    };
    const vault = new Vault(join(dir, "vault"), protection, keys.publicKey);
    await vault.init();
    await vault.importFile(oldFile, password, password);
    await vault.importFile(newFile, password, password, true, "نسخهٔ ساختاریافته");
    const { documents } = vault.active.officialDocuments;
    expect(vault.active.pdfs).toEqual([]);
    expect(documents).toHaveLength(2);
    const historical = documents[1];
    const html = renderActiveOfficialDocument(vault.active, historical.contractId, historical.revision);
    expect(html).toContain("۰۰۱۷");
    expect(html).toContain("نسخهٔ تاریخی");
    expect(html).not.toContain("نسخهٔ جاری");
    expect(() => renderActiveOfficialDocument(vault.active, randomUUID(), historical.revision)).toThrow();
    expect(() => renderActiveOfficialDocument(vault.active, historical.contractId, randomUUID())).toThrow();
    await vault.select(legacy.id);
    expect(vault.active.pdfs).toEqual(legacy.pdfs);
    expect(vault.active.officialDocuments).toBeUndefined();
    expect(() => renderActiveOfficialDocument(vault.active, historical.contractId, historical.revision)).toThrow();
    vault.lock();
    expect(() => renderActiveOfficialDocument(vault.active, historical.contractId, historical.revision)).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("rejects structured documents outside the authorized scope or with invalid revision and asset bindings", () => {
  for (const change of [
    input => { input.data.finance = []; },
    input => { input.officialDocuments.documents[0].contractId = randomUUID(); },
    input => { input.officialDocuments.documents[0].serial = "0019"; },
    input => { input.officialDocuments.documents.push(input.officialDocuments.documents[0]); },
    input => { input.officialDocuments.template.pages[0].sha256 = "0".repeat(64); },
    input => { input.officialDocuments.documents[0].values.templateVersion = "unknown"; },
    input => { input.reader = 1; },
  ]) {
    const { current } = documentFixture();
    change(current);
    expect(() => checkSnapshot(current)).toThrow();
  }
});
