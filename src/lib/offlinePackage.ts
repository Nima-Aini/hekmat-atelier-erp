import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  createHash,
  scrypt,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { fields, modules, type Snapshot, type Module, type StructuredOfficialArchive } from "./offlineFields";

export const maxSize = 24 * 1024 * 1024;
const magic = Buffer.from("HEKMAT01");
const uid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const digest = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");
export class InvalidPackage extends Error {}
function check(ok: unknown): asserts ok {
  if (!ok) throw new InvalidPackage("ساختار، نسخه یا مجوزهای بسته معتبر نیست.");
}
function exact(value: object, keys: string) {
  check(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).sort().join(" ") === keys.split(" ").sort().join(" "),
  );
}
function validDate(v: string) {
  return (
    typeof v === "string" &&
    Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString() === v
  );
}
function checkOfficialDocuments(archive: StructuredOfficialArchive, s: Snapshot) {
  exact(archive, "template documents");
  exact(archive.template, "version pages");
  const { version, pages } = archive.template;
  check(version === "fardis-v1" && Array.isArray(pages) && pages.length === 2);
  for (const page of pages) {
    exact(page, "sha256 bytes");
    check(typeof page.bytes === "string" && page.bytes.length <= 3_333_336);
    const bytes = Buffer.from(page.bytes, "base64");
    check(bytes.length >= 4 && bytes.length <= 2_500_000 &&
      bytes[0] === 255 && bytes[1] === 216 && bytes.at(-2) === 255 && bytes.at(-1) === 217 &&
      bytes.toString("base64") === page.bytes && digest(bytes) === page.sha256);
    Object.freeze(page);
  }
  check(Array.isArray(archive.documents) && archive.documents.length > 0 && archive.documents.length <= 100);
  const contracts = new Map((s.data.contracts ?? []).filter(row => row.status === "signed" && row.serial)
    .map(row => [row.id, row.serial]));
  const finance = new Set((s.data.finance ?? []).filter(row => row.kind === "contract").map(row => row.id));
  const revisions = new Set<string>();
  for (const document of archive.documents) {
    exact(document, "contractId revision serial values");
    check(typeof document.contractId === "string" && contracts.has(document.contractId) && finance.has(document.contractId));
    check(typeof document.revision === "string" && (document.revision === "current" || uid.test(document.revision)));
    check(typeof document.serial === "string" && /^\d{4}$/.test(document.serial));
    if (document.revision === "current") check(contracts.get(document.contractId) === document.serial);
    const key = `${document.contractId}:${document.revision.toLowerCase()}`;
    check(!revisions.has(key));
    revisions.add(key);
    check(document.values && typeof document.values === "object" && !Array.isArray(document.values));
    check(document.values.templateVersion === version);
    const fields = Object.entries(document.values);
    check(fields.length <= 100 && fields.every(([key, value]) =>
      /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(key) && typeof value === "string" && value.length <= 8192));
    Object.freeze(document.values);
    Object.freeze(document);
  }
  Object.freeze(pages);
  Object.freeze(archive.template);
  Object.freeze(archive.documents);
  Object.freeze(archive);
}

export function checkSnapshot(s: Snapshot) {
  if (s?.access !== undefined)
    check(typeof s.access === "string" && /^[a-f0-9]{64}$/.test(s.access));
  exact(
    s,
    "version reader id atelier atelierName user userName time scope reports data pdfs" +
      (s?.access !== undefined ? " access" : "") +
      (s?.serials !== undefined ? " serials" : "") +
      (s?.reader === 2 ? " officialDocuments" : ""),
  );
  check(
    s.version === 1 &&
      (s.reader === 1 || s.reader === 2) &&
      typeof s.id === "string" &&
      uid.test(s.id) &&
      typeof s.user === "string" &&
      uid.test(s.user) &&
      typeof s.atelier === "string" &&
      /^[a-z][a-z0-9-]{1,42}$/.test(s.atelier) &&
      validDate(s.time),
  );
  for (const name of [s.atelierName, s.userName])
    check(typeof name === "string" && name.length > 0 && name.length <= 180);
  check(
    Array.isArray(s.scope) &&
      s.scope.length > 0 &&
      s.scope.length <= Object.keys(modules).length &&
      new Set(s.scope).size === s.scope.length,
  );
  check(
    typeof s.reports === "boolean" &&
      (!s.reports || s.scope.includes("finance")),
  );
  check(
    s.scope.every((k) => typeof k === "string" && Object.hasOwn(modules, k)),
  );
  if (s.serials !== undefined) {
    check(
      typeof s.serials === "string" &&
        /^\d{4}-\d{4}$/.test(s.serials) &&
        s.serials.slice(0, 4) <= s.serials.slice(5) &&
        s.scope.includes("contracts") &&
        s.scope.every((k) => ["contracts", "finance", "customers"].includes(k)),
    );
  }
  exact(s.data, s.scope.join(" "));
  let total = 0;
  for (const key of s.scope as Module[]) {
    const rows = s.data[key];
    check(Array.isArray(rows) && (total += rows.length) <= 30000);
    const keys = new Set(["id", "title", ...fields[key].split(" ")]),
      ids = new Set<string>();
    for (const row of rows) {
      check(
        row &&
          typeof row === "object" &&
          !Array.isArray(row) &&
          uid.test(row.id) &&
          !ids.has(row.id) &&
          typeof row.title === "string",
      );
      ids.add(row.id);
      for (const [k, v] of Object.entries(row)) {
        check(keys.has(k) && typeof v === "string" && v.length <= 8192);
        if (k.endsWith("Id")) check(uid.test(v));
        if (["date", "end", "delivery", "program"].includes(k))
          check(validDate(v));
        if (["amount", "balance", "paid", "deposit", "discount"].includes(k))
          check(/^-?\d{1,15}(\.\d{1,2})?$/.test(v));
      }
      if (key === "finance")
        check(
          [
            "invoice",
            "payment",
            "outflow",
            "expense",
            "contract",
            "installment",
          ].includes(row.kind) && !!row.amount,
        );
      if (
        [
          "contracts",
          "finance",
          "calendar",
          "reservations",
          "visits",
          "bookings",
        ].includes(key)
      )
        check(!!row.date);
      if (row.serial) check(/^\d{4}$/.test(row.serial));
      Object.freeze(row);
    }
    Object.freeze(rows);
  }
  if (s.serials) {
    const [from, to] = s.serials.split("-");
    const rows = s.data.contracts!;
    const ids = new Set(rows.map((r) => r.id));
    const customers = new Set(rows.map((r) => r.customerId));
    check(
      rows.length > 0 &&
        rows.every(
          (r) =>
            r.status === "signed" &&
            !!r.serial &&
            r.serial >= from &&
            r.serial <= to,
        ),
    );
    check(
      (s.data.finance || []).every(
        (r) => !!r.contractId && ids.has(r.contractId),
      ),
    );
    check((s.data.customers || []).every((r) => customers.has(r.id)));
  }
  check(Array.isArray(s.pdfs) && s.pdfs.length <= 100);
  const found = new Set<string>();
  for (const doc of s.pdfs) {
    exact(doc, "kind id sha256 bytes");
    check(
      typeof doc.id === "string" &&
        uid.test(doc.id) &&
        !found.has(doc.kind + doc.id) &&
        typeof doc.bytes === "string",
    );
    found.add(doc.kind + doc.id);
    if (doc.kind === "official") {
      check(
        s.data.contracts?.some(
          (r) => r.id === doc.id && r.status === "signed" && r.serial,
        ),
      );
      check(
        s.data.finance?.some((r) => r.kind === "contract" && r.id === doc.id),
      );
    } else if (doc.kind === "invoice")
      check(
        s.data.finance?.some((r) => r.kind === "invoice" && r.id === doc.id),
      );
    else check(doc.kind === "report" && s.reports && doc.id === s.user);
    const b = Buffer.from(doc.bytes, "base64");
    check(
      b.length <= 8388608 &&
        b.toString("base64") === doc.bytes &&
        digest(b) === doc.sha256 &&
        b.subarray(0, 5).toString() === "%PDF-" &&
        b.subarray(-128).toString().trimEnd().endsWith("%%EOF"),
    );
    Object.freeze(doc);
  }
  if (s.reader === 2) checkOfficialDocuments(s.officialDocuments, s);
  Object.freeze(s.pdfs);
  Object.freeze(s.scope);
  Object.freeze(s.data);
  return Object.freeze(s);
}
export function derive(password: string, salt: Buffer) {
  check(
    typeof password === "string" &&
      password.length >= 12 &&
      Buffer.byteLength(password) <= 256 &&
      salt.length === 16,
  );
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      32,
      { N: 65536, r: 8, p: 1, maxmem: 96 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)),
    ),
  );
}
export function encrypt(raw: Buffer, key: Buffer) {
  const nonce = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key, nonce);
  const bytes = Buffer.concat([cipher.update(raw), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), bytes]);
}
export function decrypt(box: Buffer, key: Buffer) {
  const cipher = createDecipheriv("aes-256-gcm", key, box.subarray(0, 12));
  cipher.setAuthTag(box.subarray(12, 28));
  return Buffer.concat([cipher.update(box.subarray(28)), cipher.final()]);
}
export async function seal(s: Snapshot, password: string, signer: KeyObject) {
  check(signer.asymmetricKeyType === "ed25519" && signer.type === "private");
  const raw = Buffer.from(JSON.stringify(checkSnapshot(s)));
  check(raw.length + 116 <= maxSize);
  const salt = randomBytes(16),
    key = await derive(password, salt);
  try {
    const body = Buffer.concat([magic, salt, encrypt(raw, key)]);
    return Buffer.concat([body, sign(null, body, signer)]);
  } finally {
    key.fill(0);
    raw.fill(0);
  }
}
export async function unseal(
  file: Buffer,
  password: string,
  publicKey: KeyObject,
) {
  check(
    file.length > 116 &&
      file.length <= maxSize &&
      file.subarray(0, 8).equals(magic) &&
      publicKey.asymmetricKeyType === "ed25519" &&
      publicKey.type === "public",
  );
  const body = file.subarray(0, -64);
  if (!verify(null, body, publicKey, file.subarray(-64)))
    throw new InvalidPackage(
      "امضای بسته نامعتبر است یا این نسخه از برنامه کلید دیگری دارد.",
    );
  const key = await derive(password, file.subarray(8, 24));
  try {
    let plain;
    try {
      plain = decrypt(body.subarray(24), key);
    } catch {
      throw new InvalidPackage("رمز بسته درست نیست.");
    }
    try {
      return checkSnapshot(JSON.parse(plain.toString("utf8")));
    } finally {
      plain.fill(0);
    }
  } finally {
    key.fill(0);
  }
}
