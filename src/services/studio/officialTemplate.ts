import { createHash } from "node:crypto";
import { readFile, stat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { atelierOfficialTemplates, systemSettings } from "@/db/schema";
import { ApiError } from "@/lib/apiError";
import { logAuditEvent } from "@/services/audit";
import type { EmployeeContext } from "@/services/access";
import type { Transaction } from "@/services/product";
import { describeOfficialReadiness, type OfficialPage, type OfficialReadiness } from "@/lib/officialReadiness";
import { officialRange } from "@/lib/officialContract";

const templateVersion = "fardis-v1";
const digests = [
  "3c51ccb58ffdbf34259162c42ff9b20f58f82351ba51bb31bc12e66566dc84d9",
  "35979479fa4f22bc69f1098e156eda42f4844a24db2c5c791d2f6e7f1cb8cec7",
];

function templateUnavailable() {
  return new ApiError(503, "قالب خصوصی قرارداد رسمی هنوز روی سرور نصب نشده است.", "OFFICIAL_TEMPLATE_UNAVAILABLE");
}
function templateIntegrityFailed() {
  return new ApiError(503, "یکپارچگی قالب خصوصی قرارداد رسمی تأیید نشد.", "OFFICIAL_TEMPLATE_INTEGRITY_FAILED");
}
const matchesPage = (page:Buffer, index:number) =>
  createHash("sha256").update(page).digest("hex") === digests[index];
function approvedPages(pages: [Buffer,Buffer]) {
  const valid = pages.every(matchesPage);
  if (!valid) throw new ApiError(422,"فقط همان دو صفحهٔ اصلی قرارداد، به ترتیب 001 و 002، پذیرفته می‌شوند.", "OFFICIAL_TEMPLATE_INVALID");
}

export async function saveOfficialTemplate(actor: EmployeeContext, pages:[Buffer,Buffer]) {
  approvedPages(pages);
  return db.transaction(async tx => {
    const [saved]=await tx.insert(atelierOfficialTemplates).values({
      id:templateVersion, firstPage:pages[0].toString("base64"), secondPage:pages[1].toString("base64"),
    }).onConflictDoNothing().returning({id:atelierOfficialTemplates.id});
    if(saved) await logAuditEvent("ATELIER_OFFICIAL_TEMPLATE_INSTALLED","settings",templateVersion,{pageCount:2},
      {userId:actor.employeeId,employeeId:actor.employeeId,userName:actor.employeeName},tx);
    return {installed:true};
  });
}
export async function saveOfficialTemplatePage(actor: EmployeeContext, page: OfficialPage, bytes: Buffer) {
  if (!matchesPage(bytes,page-1)) {
    if (matchesPage(bytes,page===1 ? 1 : 0)) throw new ApiError(422,`فایل انتخاب‌شده برای صفحهٔ ${page === 1 ? "دوم" : "اول"} است. ترتیب عکس‌ها را عوض کنید.`);
    throw new ApiError(422,`فایل صفحهٔ ${page === 1 ? "اول" : "دوم"} با قالب اصلی یکی نیست. همان فایل اصلی JPEG را بدون ذخیرهٔ مجدد انتخاب کنید.`);
  }
  const id=`${templateVersion}:page${page}`;
  return db.transaction(async tx => {
    const [saved]=await tx.insert(atelierOfficialTemplates).values({
      id, firstPage:page===1 ? bytes.toString("base64") : "", secondPage:page===2 ? bytes.toString("base64") : "",
    }).onConflictDoUpdate({
      target: atelierOfficialTemplates.id,
      set: page === 1 ? { firstPage: bytes.toString("base64") } : { secondPage: bytes.toString("base64") },
      setWhere: page === 1 ? sql`${atelierOfficialTemplates.firstPage} <> excluded.first_page` :
        sql`${atelierOfficialTemplates.secondPage} <> excluded.second_page`,
    }).returning({id:atelierOfficialTemplates.id});
    if(saved) await logAuditEvent("ATELIER_OFFICIAL_TEMPLATE_PAGE_INSTALLED","settings",id,{page},
      {userId:actor.employeeId,employeeId:actor.employeeId,userName:actor.employeeName},tx);
  });
}

async function databasePages(tx: typeof db | Transaction) {
  const [whole,one,two] = await Promise.all([templateVersion,`${templateVersion}:page1`,`${templateVersion}:page2`].map(id=>
    tx.select().from(atelierOfficialTemplates).where(eq(atelierOfficialTemplates.id,id)).limit(1).then(rows=>rows[0])));
  const approvedPage = (index: number, stored: Array<string | undefined>) => {
    const bytes = stored.map(value => Buffer.from(value ?? "", "base64")).find(candidate => matchesPage(candidate, index)) ?? null;
    return { bytes, invalid: !bytes && stored.some(Boolean) };
  };
  const first = approvedPage(0, [whole?.firstPage, one?.firstPage]);
  const second = approvedPage(1, [whole?.secondPage, two?.secondPage]);
  return { first: first.bytes, second: second.bytes, invalid: first.invalid || second.invalid };
}

export async function readOfficialReadiness(): Promise<OfficialReadiness> {
  const [settings] = await db.select({ config:systemSettings.atelierConfig }).from(systemSettings)
    .where(eq(systemSettings.id,"main_config")).limit(1);
  const config=settings?.config;
  let pages: OfficialReadiness["pages"];
  if (process.env.ATELIER_OFFICIAL_TEMPLATE_DIR?.trim()) {
    const ready=await readOfficialTemplate().then(()=>true).catch(()=>false);
    pages={one:ready,two:ready};
  } else {
    const p=await databasePages(db); pages={one:!!p.first,two:!!p.second};
  }
  let range: ReturnType<typeof officialRange> = null;
  try { range=officialRange(config); } catch { /* Explain invalid persisted values in the readiness card. */ }
  let available:null|number=null;
  if(range){
    const rows = await db.select({ count:sql<number>`count(*)::int` })
      .from(sql`atelier_official_serial_history`).where(sql`serial between ${range.start} and ${range.end}`);
    available=Math.max(0,Number(range.end)-Number(range.start)+1-(rows[0]?.count??0));
  }
  return describeOfficialReadiness(config,pages,available);
}

export async function readOfficialTemplate(tx: typeof db | Transaction = db, version = templateVersion): Promise<[Buffer, Buffer]> {
  if (version !== templateVersion) throw templateUnavailable();
  const root = process.env.ATELIER_OFFICIAL_TEMPLATE_DIR?.trim();
  if (root) {
    if (!isAbsolute(root)) throw templateIntegrityFailed();
    const pages = await Promise.allSettled(["1.jpg","2.jpg"].map(async name => {
        const file = await realpath(join(root,name));
        if (relative(resolve("public"), file).split(/[\\/]/)[0] !== "..") throw templateIntegrityFailed();
        const info = await stat(file);
        if (!info.isFile() || info.size < 4 || info.size > 2_500_000) throw templateIntegrityFailed();
        return readFile(file);
    }));
    const invalid = pages.some((result, index) => result.status === "rejected"
      ? (result.reason as NodeJS.ErrnoException)?.code !== "ENOENT"
      : process.env.NODE_ENV !== "test" && !matchesPage(result.value, index));
    if (invalid) throw templateIntegrityFailed();
    const [first, second] = pages;
    if (first.status !== "fulfilled" || second.status !== "fulfilled") throw templateUnavailable();
    return [first.value, second.value];
  }
  const {first, second, invalid} = await databasePages(tx);
  if (invalid) throw templateIntegrityFailed();
  if (!first || !second) throw templateUnavailable();
  return [first, second];
}
