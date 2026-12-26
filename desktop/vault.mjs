import { compatibleLegacy, openPlatformPackage } from "./platform-root.mjs";
import { readdir } from "node:fs/promises";
import { open, rename, rm, mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  digest,
  unseal,
  derive,
  encrypt,
  decrypt,
  maxSize,
  checkSnapshot,
  InvalidPackage,
} from "../src/lib/offlinePackage.ts";

export async function boundedRead(path, limit = maxSize) {
  const f = await open(path, "r");
  try {
    const meta = await f.stat();
    if (!meta.isFile() || meta.size > limit || meta.size < 1)
      throw new InvalidPackage("نوع یا اندازهٔ فایل معتبر نیست.");
    const b = Buffer.alloc(meta.size);
    for (let offset = 0; offset < b.length;) {
      const { bytesRead } = await f.read(b, offset, b.length - offset, offset);
      if (!bytesRead) throw Error("truncated");
      offset += bytesRead;
    }
    return b;
  } finally {
    await f.close();
  }
}
export class Vault {
  #active = null;
  #salt;
  #key;
  #generation = 0;
  constructor(folder, protection, publicKey, operational = false) {
    this.platform = operational === "platform";
    this.pin = operational
      ? digest(publicKey.export({ format: "der", type: "spki" }))
      : null;
    this.path = join(folder, "snapshot.v1");
    this.temp = this.path + ".pending";
    this.folder = folder;
    this.protection = protection;
    this.publicKey = publicKey;
  }
  async init() {
    await mkdir(this.folder, { recursive: true });
    await rm(this.temp, { force: true });
  }
  async exists() {
    try {
      await stat(this.path);
      return true;
    } catch (err) {
      if (err.code === "ENOENT") return false;
      throw err;
    }
  }
  get active() {
    return this.#active;
  }
  lock() {
    this.#generation++;
    this.#entries = [];
    this.#tenant = null;
    this.#active = null;
    this.#key?.fill(0);
    this.#key = undefined;
    this.#salt = undefined;
  }
  #entries = [];
  #tenant = null;
  get archives() {
    return this.#entries.map(({ id, time, label }) => ({ id, time, label }));
  }
  async #clean(entries) {
    const keep = new Set(entries.map((e) => e.hash + ".hka"));
    for (const name of await readdir(this.folder))
      if (/^[a-f0-9]{64}\.hka$/.test(name) && !keep.has(name))
        await rm(join(this.folder, name), { force: true });
  }
  async #read(entry) {
    const box = await boundedRead(
      join(this.folder, entry.hash + ".hka"),
      maxSize + 64,
    );
    if (digest(box) !== entry.hash)
      throw new InvalidPackage("بایگانی آسیب دیده است.");
    const key = Buffer.from(entry.key, "base64");
    const plain = decrypt(box, key);
    try {
      const s = checkSnapshot(JSON.parse(plain.toString()));
      if (
        s.id !== entry.id ||
        s.time !== entry.time ||
        s.user !== entry.user ||
        s.atelier !== entry.atelier ||
        s.access !== entry.access
      )
        throw Error();
      return s;
    } finally {
      plain.fill(0);
      key.fill(0);
    }
  }
  async select(id) {
    const epoch = this.#generation,
      entry = this.#entries.find((e) => e.id === id);
    if (!this.active || !entry) throw Error();
    const snapshot = await this.#read(entry);
    if (epoch !== this.#generation) throw Error();
    this.#active = snapshot;
  }
  async unlock(password) {
    const generation = this.#generation;
    const wrapped = await boundedRead(this.path, 2 * maxSize);
    const bytes = Buffer.from(
      (await this.protection.decryptStringAsync(wrapped)).result,
      "base64",
    );
    const salt = bytes.subarray(0, 16),
      key = await derive(password, salt);
    let plain;
    try {
      plain = decrypt(bytes.subarray(16), key);
      const value = JSON.parse(plain.toString());
      if ((value.signer ?? null) !== this.pin && !(this.platform && compatibleLegacy(this.pin, value.signer, value.tenant) && value.archives?.length && value.archives.every(e => e.atelier === "legacy"))) throw Error();
      const entries = value.archives || [];
      if (
        entries.length > 32 ||
        entries.some(
          (e) =>
            !/^[a-f0-9]{64}$/.test(e.hash) ||
            e.user !== entries[0].user ||
            e.atelier !== entries[0].atelier ||
            e.access !== entries[0].access,
        )
      )
        throw Error();
      const snapshot = entries.length
        ? await this.#read(entries[0])
        : checkSnapshot(this.pin ? value.snapshot : value);
      if (this.#generation !== generation) throw Error();
      this.#active = snapshot;
      this.#entries = entries;
      this.#tenant = value.tenant ?? null;
      this.#key = key;
      this.#salt = Buffer.from(salt);
      await this.#clean(entries).catch(() => {});
    } catch {
      key.fill(0);
      throw new InvalidPackage(
        "رمز محلی نادرست است یا نسخهٔ ذخیره‌شده آسیب دیده است.",
      );
    } finally {
      plain?.fill(0);
      bytes.fill(0);
    }
  }
  async importFile(file, password, local, keep = false, label = "") {
    const generation = this.#generation,
      previous = this.active;
    if (!previous && (await this.exists())) throw Error("locked");
    if (
      typeof keep !== "boolean" ||
      typeof label !== "string" ||
      label.length > 60
    )
      throw Error();
    const raw = await boundedRead(file, maxSize + 160);
    const { snapshot, tenant } = this.platform
      ? await openPlatformPackage(raw, password, this.publicKey)
      : { snapshot: await unseal(raw, password, this.publicKey), tenant: null };
    if (previous) {
      if (
        snapshot.atelier !== previous.atelier ||
        snapshot.user !== previous.user ||
        this.#tenant !== tenant
      )
        throw new InvalidPackage("این بسته به کاربر یا آتلیهٔ دیگری تعلق دارد.");
      if (
        snapshot.time <= (this.#entries[0]?.time ?? previous.time) ||
        this.#entries.some((e) => e.id === snapshot.id)
      )
        throw new InvalidPackage("بسته باید از آخرین ورودی جدیدتر باشد.");
    }
    const compatible =
      previous &&
      snapshot.access === previous.access &&
      snapshot.reports === previous.reports &&
      JSON.stringify([...snapshot.scope].sort()) ===
        JSON.stringify([...previous.scope].sort());
    const entries = compatible
      ? this.#entries.filter((e) => keep || e.id !== previous.id)
      : [];
    if (entries.length >= 32)
      throw new InvalidPackage(
        "ظرفیت ۳۲ بایگانی پر است. یکی را برای جایگزینی انتخاب کنید.",
      );
    const salt = this.#salt || randomBytes(16),
      key = this.#key ? Buffer.from(this.#key) : await derive(local, salt);
    const created = [];
    const store = async (s, title) => {
      const secret = randomBytes(32),
        plain = Buffer.from(JSON.stringify(s));
      try {
        const box = encrypt(plain, secret),
          hash = digest(box),
          path = join(this.folder, hash + ".hka");
        const f = await open(path, "wx", 0o600);
        created.push(path);
        try {
          await f.writeFile(box);
          await f.sync();
        } finally {
          await f.close();
        }
        if (digest(await boundedRead(path, maxSize + 64)) !== hash)
          throw Error();
        return {
          hash,
          key: secret.toString("base64"),
          id: s.id,
          user: s.user,
          atelier: s.atelier,
          access: s.access,
          time: s.time,
          label: title.trim() || s.serials || s.time.slice(0, 10),
        };
      } finally {
        secret.fill(0);
        plain.fill(0);
      }
    };
    let committed = false,
      ownsTemp = false;
    try {
      if (compatible && keep && !this.#entries.length)
        entries.push(await store(previous, ""));
      entries.unshift(await store(snapshot, label));
      const plain = Buffer.from(
        JSON.stringify({ signer: this.pin, tenant, archives: entries }),
      );
      const encoded = Buffer.concat([salt, encrypt(plain, key)]).toString(
        "base64",
      );
      plain.fill(0);
      const data = await this.protection.encryptStringAsync(encoded);
      const f = await open(this.temp, "wx", 0o600);
      ownsTemp = true;
      try {
        await f.writeFile(data);
        await f.sync();
      } finally {
        await f.close();
      }
      if (
        !(await boundedRead(this.temp)).equals(data) ||
        generation !== this.#generation
      )
        throw Error("interrupted");
      await rename(this.temp, this.path);
      committed = true;
      if (generation === this.#generation) {
        this.#key?.fill(0);
        this.#key = Buffer.from(key);
        this.#salt = salt;
        this.#entries = entries;
        this.#tenant = tenant;
        this.#active = snapshot;
      }
      await this.#clean(entries).catch(() => {});
    } finally {
      key.fill(0);
      if (!committed)
        for (const path of created)
          await rm(path, { force: true }).catch(() => {});
      if (ownsTemp) await rm(this.temp, { force: true }).catch(() => {});
    }
  }
  async erase() {
    if (!this.active) throw Error("locked");
    await rm(this.path);
    this.lock();
    await this.#clean([]);
  }
}
