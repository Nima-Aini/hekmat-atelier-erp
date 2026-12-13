import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sample, restrict, demoPassword as password } from "./demo.mjs";
import {
  seal,
  unseal,
  checkSnapshot,
  maxSize,
} from "../src/lib/offlinePackage.ts";
import { Vault } from "./vault.mjs";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const sign = (s) => seal(s, password, privateKey);
const admin = sample();
const packet = await sign(admin);
test("authenticated encrypted roundtrip preserves PDF bytes", async () => {
  assert(!packet.includes(admin.atelierName));
  assert(!packet.includes("%PDF"));
  assert.deepEqual(await unseal(packet, password, publicKey), admin);
  await assert.rejects(unseal(packet, password + "!", publicKey));
  await assert.rejects(
    unseal(packet, password, generateKeyPairSync("ed25519").publicKey),
  );
});
test("reject modified header, body, signature, archive, oversize", async () => {
  for (const index of [0, 10, 26, 54, packet.length - 1]) {
    const bad = Buffer.from(packet);
    bad[index] ^= 1;
    await assert.rejects(unseal(bad, password, publicKey));
  }
  for (const file of [
    Buffer.from("PK../malware.exe"),
    Buffer.alloc(maxSize + 1),
    packet.subarray(0, -1),
  ])
    await assert.rejects(unseal(file, password, publicKey));
});
test("closed schema, scope, PDF association and digest", () => {
  for (const mutate of [
    (s) => s.version++,
    (s) => s.reader++,
    (s) => s.scope.pop(),
    (s) => s.scope.push("platform"),
    (s) => (s.data.contracts[0].secret = "x"),
    (s) => (s.pdfs[0].path = "../doc"),
    (s) => (s.pdfs[0].id = s.user),
    (s) => (s.pdfs[0].bytes = "TVqQ"),
    (s) => (s.data.finance[0].amount = "Infinity"),
  ]) {
    const s = structuredClone(admin);
    mutate(s);
    assert.throws(() => checkSnapshot(s));
  }
  const narrow = restrict(admin);
  assert(!narrow.data.finance);
  assert.throws(() => checkSnapshot({ ...narrow, pdfs: admin.pdfs }));
  assert.throws(() => checkSnapshot({ ...narrow, reports: true }));
});
test("atomic local replacement, lock, upgrade, identity and access reduction", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "hekmat-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const protection = {
    encryptStringAsync: async (s) => Buffer.from(s),
    decryptStringAsync: async (b) => ({ result: b.toString() }),
  };
  const file = join(folder, "input.hekmat"),
    local = "independent device password";
  let vault = new Vault(folder, protection, publicKey);
  await vault.init();
  await writeFile(file, packet);
  await vault.importFile(file, password, local);
  assert.throws(() => {
    vault.active.data.customers[0].title = "edit";
  });
  const good = await readFile(vault.path);
  assert(!good.includes(admin.userName));
  vault.lock();
  assert.equal(vault.active, null);
  await assert.rejects(vault.erase());
  await writeFile(vault.temp, "interrupted");
  vault = new Vault(folder, protection, publicKey);
  await vault.init();
  await assert.rejects(vault.unlock(password));
  await vault.unlock(local);
  assert.deepEqual(vault.active, admin);
  const next = {
    ...restrict(admin),
    user: admin.user,
    time: new Date(Date.parse(admin.time) + 1).toISOString(),
  };
  for (const bad of [
    packet,
    Buffer.from("invalid"),
    await sign({ ...next, atelier: "demo-b" }),
    await sign({ ...next, user: sample().user }),
    await sign({ ...next, time: new Date(0).toISOString() }),
  ]) {
    await writeFile(file, bad);
    await assert.rejects(vault.importFile(file, password, ""));
    assert.deepEqual(await readFile(vault.path), good);
  }
  await writeFile(file, await sign(next));
  await writeFile(vault.temp, "simulate exclusive file conflict");
  await assert.rejects(vault.importFile(file, password, ""));
  assert.deepEqual(await readFile(vault.path), good);
  await vault.importFile(file, password, "");
  vault.lock();
  await vault.unlock(local);
  assert.equal(vault.active.data.finance, undefined);
  assert.equal(vault.active.pdfs.length, 0);
  const bound = new Vault(folder, protection, publicKey, true);
  await assert.rejects(bound.unlock(local));
  await vault.erase();
  await writeFile(file, packet);
  await bound.importFile(file, password, local);
  bound.lock();
  await assert.rejects(
    new Vault(
      folder,
      protection,
      generateKeyPairSync("ed25519").publicKey,
      true,
    ).unlock(local),
  );
  await assert.rejects(vault.unlock(local));
  await bound.unlock(local);
  await bound.erase();
  assert(!(await vault.exists()));
});
