import { generateKeyPairSync, randomUUID } from "node:crypto";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { jsPDF } from "jspdf";
import { seal, digest } from "../src/lib/offlinePackage.ts";
export const demoPassword = "Hekmat-Demo-1405";
export function sample() {
  const now = new Date();
  now.setUTCHours(8, 0, 0, 0);
  const date = (days) => new Date(+now + 86400000 * days).toISOString();
  const customers = [
    "مینا نوری",
    "رضا بهرامی",
    "ندا سهرابی",
    "آرمان زمانی",
    "نازنین حسینی",
    "مریم مرادی",
  ].map((title, i) => ({
    id: randomUUID(),
    title,
    mobile: "0900000000" + i,
    city: ["کرج", "تهران", "فردیس"][i % 3],
    address: "خیابان نمونه، پلاک " + (i + 1),
  }));
  const contracts = customers.map((c, i) => ({
    id: randomUUID(),
    title: "قرارداد " + (140510 + i),
    customerId: c.id,
    date: date(-7 - i),
    program: date(i + 1),
    delivery: date(i + 18),
    status: i < 4 ? "signed" : "draft",
    ...(i < 4 ? { serial: String(1101 + i) } : {}),
    services: [
      "پکیج نقره‌ای، آلبوم و پرتره",
      "عکاسی مراسم و فیلم‌برداری",
      "عکاسی کودک",
    ][i % 3],
    location: "استودیو نمونه",
    notes: "اطلاعات ساختگی برای آزمون نمایش آفلاین",
  }));
  const calendar = contracts
    .slice(0, 4)
    .map((r, i) => ({
      id: r.id,
      title: r.services,
      date: r.program,
      end: date(i + 2),
      status: "signed",
      location: r.location,
    }));
  const finance = contracts.slice(0, 4).flatMap((r, i) => {
    const amount = String(12500000 + 1000000 * i),
      balance = String(+amount - 5000000);
    return [
      {
        id: r.id,
        title: r.title,
        contractId: r.id,
        kind: "contract",
        amount,
        discount: "500000",
        deposit: "5000000",
        date: r.date,
        status: "signed",
      },
      {
        id: randomUUID(),
        title: "صورتحساب " + (101 + i),
        contractId: r.id,
        kind: "invoice",
        amount,
        balance,
        paid: "5000000",
        date: r.date,
        status: "issued",
      },
      {
        id: randomUUID(),
        title: "بیعانه",
        contractId: r.id,
        kind: "payment",
        amount: "5000000",
        date: r.date,
        status: "completed",
        method: "pos",
      },
      {
        id: randomUUID(),
        title: "قسط اول",
        contractId: r.id,
        kind: "installment",
        amount: balance,
        date: date(i + 10),
      },
    ];
  });
  const data = {
    customers,
    contracts,
    calendar,
    reservations: [
      {
        id: randomUUID(),
        title: "مشاوره و انتخاب عکس",
        date: date(3),
        status: "pending",
      },
    ],
    finance,
    reminders: [
      {
        id: randomUUID(),
        title: "تحویل آلبوم نمونه",
        date: date(4),
        status: "pending",
      },
    ],
    equipment: [
      {
        id: randomUUID(),
        title: "دوربین استودیو",
        category: "عکاسی",
        status: "active",
      },
    ],
    personnel: [
      { id: randomUUID(), title: "سارا نمونه", role: "عکاس", status: "active" },
    ],
    visits: [
      { id: randomUUID(), title: "پرتره", date: date(-2), status: "completed" },
    ],
    bookings: [
      {
        id: randomUUID(),
        title: "دوربین استودیو",
        date: date(1),
        end: date(2),
        status: "reserved",
      },
    ],
    services: [{ id: randomUUID(), title: "آلبوم و پرتره", category: "عکاسی" }],
  };
  const pdf = new jsPDF({ format: "a3", unit: "mm" });
  for (let i = 1; i <= 2; i++) {
    if (i === 2) pdf.addPage("a3");
    pdf.setFillColor(26, 26, 32);
    pdf.rect(15, 15, 267, 36, "F");
    pdf.setTextColor(255);
    pdf.setFontSize(22);
    pdf.text("HEKMAT   /   ATELIER", 25, 37);
    pdf.setTextColor(48);
    pdf.setFontSize(18);
    pdf.text("SYNTHETIC PRINT TEST     1101     |     " + i + " / 2", 25, 76);
    pdf.setFontSize(13);
    pdf.text(
      "A3   -   297 x 420 mm   -   Print at 100%   -   No legal value",
      25,
      95,
    );
    pdf.line(25, 120, 125, 120);
    pdf.text("100 mm", 25, 128);
    pdf.rect(15, 15, 267, 390);
  }
  const raw = Buffer.from(pdf.output("arraybuffer"));
  return {
    version: 1,
    reader: 1,
    id: randomUUID(),
    atelier: "demo-a",
    atelierName: "آتلیه آزمایشی الف",
    user: randomUUID(),
    userName: "مدیر نمونه",
    time: date(0),
    scope: Object.keys(data),
    reports: true,
    data,
    pdfs: [
      {
        id: contracts[0].id,
        kind: "official",
        sha256: digest(raw),
        bytes: raw.toString("base64"),
      },
    ],
  };
}
export function restrict(s) {
  const { customers, contracts, calendar } = s.data;
  const data = {
    customers: customers.slice(0, 2),
    contracts: contracts.slice(0, 2),
    calendar: calendar.slice(0, 2),
  };
  return {
    ...s,
    id: randomUUID(),
    user: randomUUID(),
    userName: "منشی نمونه",
    scope: Object.keys(data),
    reports: false,
    data,
    pdfs: [],
  };
}
export async function generate(dir) {
  await mkdir(dir, { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  await writeFile(
    join(dir, "trust.pem"),
    publicKey.export({ format: "pem", type: "spki" }),
    { flag: "wx" },
  );
  const admin = sample(),
    other = sample();
  const image = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8Af3//2Q==";
  const page = { bytes: image, sha256: digest(Buffer.from(image, "base64")) };
  const contract = admin.data.contracts[0];
  const structured = {
    ...admin,
    id: randomUUID(),
    reader: 2,
    time: new Date(Date.parse(admin.time) + 30000).toISOString(),
    pdfs: [],
    officialDocuments: {
      template: { version: "fardis-v1", pages: [page, page] },
      documents: [
        { contractId: contract.id, revision: "current", serial: contract.serial,
          values: { templateVersion: "fardis-v1", customerName: "مشتری نسخهٔ جاری ساختگی" } },
        { contractId: contract.id, revision: randomUUID(), serial: "1099",
          values: { templateVersion: "fardis-v1", customerName: "مشتری نسخهٔ تاریخی ساختگی" } },
      ],
    },
  };
  other.atelier = "demo-b";
  other.atelierName = "آتلیه آزمایشی ب";
  other.user = admin.user;
  other.data.customers[0].title = "مشتری اختصاصی ب";
  const updated = {
    ...restrict(admin),
    user: admin.user,
    userName: admin.userName,
    time: new Date(Date.parse(admin.time) + 60000).toISOString(),
  };
  for (const [name, info] of Object.entries({
    admin,
    structured,
    secretary: restrict(admin),
    "other-atelier": other,
    "reduced-access": updated,
  })) {
    await writeFile(
      join(dir, name + ".hekmat"),
      await seal(info, demoPassword, privateKey),
    );
  }
}
