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
    this.#active = null;
    this.#key?.fill(0);
    this.#key = undefined;
    this.#salt = undefined;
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
      const value = JSON.parse(plain.toString("utf8"));
      if (this.pin && value.signer !== this.pin) throw Error();
      const snapshot = checkSnapshot(this.pin ? value.snapshot : value);
      if (this.#generation !== generation) throw Error("locked");
      this.#active = snapshot;
      this.#key = key;
      this.#salt = Buffer.from(salt);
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
  async importFile(file, password, local) {
    const generation = this.#generation,
      previous = this.active;
    if (!previous && (await this.exists())) throw Error("locked");
    const snapshot = await unseal(
      await boundedRead(file),
      password,
      this.publicKey,
    );
    if (previous) {
      if (
        snapshot.atelier !== previous.atelier ||
        snapshot.user !== previous.user
      )
        throw new InvalidPackage("این بسته به کاربر یا آتلیهٔ دیگری تعلق دارد.");
      if (snapshot.time <= previous.time)
        throw new InvalidPackage("تاریخ بسته باید جدیدتر از نسخهٔ فعلی باشد.");
    }
    const salt = this.#salt || randomBytes(16),
      key = this.#key ? Buffer.from(this.#key) : await derive(local, salt);
    const plain = Buffer.from(
      JSON.stringify(this.pin ? { signer: this.pin, snapshot } : snapshot),
    );
    try {
      const encoded = Buffer.concat([salt, encrypt(plain, key)]).toString(
        "base64",
      );
      const protectedData = await this.protection.encryptStringAsync(encoded);
      if (protectedData.length > maxSize * 2)
        throw new InvalidPackage("حجم نسخهٔ محلی بیش از حد مجاز است.");
      const f = await open(this.temp, "wx", 0o600);
      try {
        await f.writeFile(protectedData);
        await f.sync();
      } finally {
        await f.close();
      }
      if (
        !(await boundedRead(this.temp, maxSize * 2)).equals(protectedData) ||
        this.#generation !== generation
      )
        throw Error("interrupted");
      await rename(this.temp, this.path);
      if (this.#generation === generation) {
        this.#key?.fill(0);
        this.#key = Buffer.from(key);
        this.#salt = salt;
        this.#active = snapshot;
      }
    } finally {
      plain.fill(0);
      key.fill(0);
      await rm(this.temp, { force: true }).catch(() => {});
    }
  }
  async erase() {
    if (!this.active) throw Error("locked");
    await rm(this.path);
    this.lock();
  }
}
