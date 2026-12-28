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
test("0.3 platform vault format: pinned upgrade keeps encrypted files and rejects other owners",async t=>{
  const {platformRoot,compatibleLegacy}=await import("./platform-root.mjs");
  const {digest,derive,encrypt}=await import("../src/lib/offlinePackage.ts");
  const {randomBytes}=await import("node:crypto");
  const current=digest(platformRoot().export({format:"der",type:"spki"}));
  const old="830f6682a9f903e67cebe8b6b85b0e6b3ef6e8c2ab4c6b3205256c67dfce1a04";
  const tenant="9dfcc572eab0adfabe934cc4755533170b15a5dbc041ebc46b0ee6e12cc9573e";
  assert(compatibleLegacy(current,old,tenant));
  assert(!compatibleLegacy(current,old,"0".repeat(64)));
  const folder=await mkdtemp(join(tmpdir(),"upgrade-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const salt=randomBytes(16),local=await derive(password,salt),k=randomBytes(32);
  const s={...admin,atelier:"legacy",access:"a".repeat(64)};
  const box=encrypt(Buffer.from(JSON.stringify(s)),k),hash=digest(box);
  await writeFile(join(folder,hash+".hka"),box);
  const path=join(folder,"snapshot.v1");
  for(const signer of [old,current]){
    const bytes=Buffer.from(JSON.stringify({signer,tenant,archives:[{hash,key:k.toString("base64"),id:s.id,atelier:s.atelier,user:s.user,time:s.time,access:s.access,label:"test"}]}));
    const wrapped=Buffer.from(Buffer.concat([salt,encrypt(bytes,local)]).toString("base64"));
    await writeFile(path,wrapped);
    const v=new Vault(folder,{decryptStringAsync:async b=>({result:b.toString()})},platformRoot(),"platform");
    await v.init();await v.unlock(password);
    assert.equal(v.active.id,s.id);
    assert.deepEqual(await readFile(path),wrapped);
    assert.deepEqual(await readFile(join(folder,hash+".hka")),box);
  }
});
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
  await rm(vault.temp, { force: true });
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
import { sign as attest, randomUUID } from "node:crypto";
import { spki, wrap, enrolled } from "../src/lib/offlineTrust.ts";
test("enrollment, isolated archives, restart, rollback and changed project rights", async (t) => {
  const root = generateKeyPairSync("ed25519");
  const body = Buffer.concat([
    Buffer.from("HEKROOT1" + admin.atelier),
    spki(publicKey),
  ]);
  const cert = Buffer.concat([body, attest(null, body, root.privateKey)]);
  const folder = await mkdtemp(join(tmpdir(), "archive-test-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "new.hekmat"),
    local = "independent device password";
  const storage = {
    encryptStringAsync: async (s) => Buffer.from(s),
    decryptStringAsync: async (b) => ({ result: b.toString() }),
  };
  const v = new Vault(folder, storage, root.publicKey, "platform");
  await v.init();
  const make = async (i, access = "a", atelier = admin.atelier) =>
    wrap(
      cert,
      await sign({
        ...admin,
        id: randomUUID(),
        atelier,
        access: access.repeat(64),
        time: new Date(Date.parse(admin.time) + i).toISOString(),
      }),
    );
  const first = await make(1);
  await assert.rejects(enrolled(first, password, publicKey));
  await assert.rejects(
    enrolled(await make(2, "a", "other"), password, root.publicKey),
  );
  const bad = Buffer.from(first);
  bad[14] ^= 1;
  await assert.rejects(enrolled(bad, password, root.publicKey));
  const load = async (b) => {
    await writeFile(file, b);
    await v.importFile(file, password, local, true, "نمونه");
  };
  await load(first);
  const original = v.active.id;
  for (let i = 2; i <= 32; i++) await load(await make(i));
  assert.equal(v.archives.length, 32);
  await assert.rejects(load(await make(33)));
  v.lock();
  await v.unlock(local);
  await v.select(original);
  assert.equal(v.active.id, original);
  await assert.rejects(load(await make(12)));
  await load(await make(34, "b"));
  assert.equal(v.archives.length, 1);
  v.lock();
  await v.unlock(local);
  await assert.rejects(v.select(original));
  await assert.rejects(load(first));
});
