// Synthetic only. Run each scenario in a fresh Node process for independent RSS.
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sample, demoPassword } from "./demo.mjs";
import { digest, seal, unseal } from "../src/lib/offlinePackage.ts";
const n = Number(process.argv[2]),
  docs = Number(process.argv[3]);
if (
  !Number.isInteger(n) ||
  n < 1 ||
  n > 10000 ||
  !Number.isInteger(docs) ||
  docs < 0 ||
  docs > Math.min(n, 101)
)
  throw Error("Expected 1..10000 contracts and 0..101 documents");
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const base = sample();
const data = { customers: [], contracts: [], finance: [] };
const pdf = docs ? await readFile(process.argv[4]) : null;
const s = { ...base, scope: Object.keys(data), data, pdfs: [] };
const start = performance.now(),
  cpu = process.cpuUsage();
let bytes = 0,
  count = 0;
function push(k, r) {
  data[k].push(r);
  bytes += Buffer.byteLength(JSON.stringify(r)) + 1;
  count++;
}
for (let i = 0; i < n; i++) {
  const customerId = randomUUID(),
    id = randomUUID(),
    date = new Date(Date.UTC(2017, 0, 1 + (i % 3450))).toISOString();
  push("customers", {
    id: customerId,
    title: "مشتری آزمایشی " + i,
    mobile: "09000000000",
    address: "نشانی نمونه",
    city: "کرج",
  });
  push("contracts", {
    id,
    customerId,
    date,
    status: "signed",
    serial: String(i).padStart(4, "0"),
    title: "CTR-" + i,
    services: "فیلم‌برداری و عکاسی مراسم",
  });
  for (const kind of [
    "contract",
    "invoice",
    "payment",
    "installment",
    "installment",
  ])
    push("finance", {
      id: kind === "contract" ? id : randomUUID(),
      contractId: id,
      date,
      title: "ردیف آزمایشی",
      amount: "2500000.00",
      kind,
    });
  if (i < docs)
    s.pdfs.push({
      kind: "official",
      id,
      sha256: digest(pdf),
      bytes: pdf.toString("base64"),
    });
}
bytes += s.pdfs.reduce((n, d) => n + d.bytes.length, 0);
const stop =
  count > 30000
    ? "records"
    : docs > 100
      ? "documents"
      : bytes > 20 * 1024 * 1024
        ? "bytes"
        : null;
let size = 0;
if (!stop) {
  const file = await seal(s, demoPassword, privateKey);
  size = file.length;
  const roundtrip = await unseal(file, demoPassword, publicKey);
  if (roundtrip.data.customers.length !== n || roundtrip.pdfs.length !== docs)
    throw Error();
}
const used = process.cpuUsage(cpu);
console.log(
  JSON.stringify({
    n,
    docs,
    bytes,
    count,
    stop,
    size,
    ms: Math.round(performance.now() - start),
    cpuMs: Math.round((used.user + used.system) / 1000),
    peakKiB: process.resourceUsage().maxRSS,
  }),
);
