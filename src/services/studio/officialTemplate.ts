import { createHash } from "node:crypto";
import { readFile, stat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { atelierOfficialTemplates } from "@/db/schema";
import { ApiError } from "@/lib/apiError";
import { logAuditEvent } from "@/services/audit";
import type { EmployeeContext } from "@/services/access";
import type { Transaction } from "@/services/product";

const templateVersion = "fardis-v1";
const digests = [
  "3c51ccb58ffdbf34259162c42ff9b20f58f82351ba51bb31bc12e66566dc84d9",
  "35979479fa4f22bc69f1098e156eda42f4844a24db2c5c791d2f6e7f1cb8cec7",
];

function templateUnavailable() {
  return new ApiError(503, "قالب خصوصی قرارداد رسمی هنوز روی سرور نصب نشده است.", "OFFICIAL_TEMPLATE_UNAVAILABLE");
}
function approvedPages(pages: [Buffer,Buffer]) {
  const valid = pages.every((page,i)=>createHash("sha256").update(page).digest("hex") === digests[i]);
  if (!valid) throw new ApiError(422,"فقط همان دو صفحهٔ اصلی قرارداد، به ترتیب 001 و 002، پذیرفته می‌شوند.");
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
export async function readOfficialTemplate(tx: typeof db | Transaction = db): Promise<[Buffer, Buffer]> {
  const root = process.env.ATELIER_OFFICIAL_TEMPLATE_DIR?.trim();
  if (root) {
    if (!isAbsolute(root)) throw templateUnavailable();
    try {
      const pages = await Promise.all(["1.jpg","2.jpg"].map(async name => {
        const file = await realpath(join(root,name));
        if (relative(resolve("public"), file).split(/[\\/]/)[0] !== "..") throw templateUnavailable();
        const info = await stat(file);
        if (!info.isFile() || info.size < 4 || info.size > 2_500_000) throw templateUnavailable();
        return readFile(file);
      }));
      const result:[Buffer,Buffer]=[pages[0],pages[1]];
      if (process.env.NODE_ENV !== "test") approvedPages(result);
      return result;
    } catch { throw templateUnavailable(); }
  }
  const [stored]=await tx.select().from(atelierOfficialTemplates).where(eq(atelierOfficialTemplates.id,templateVersion)).limit(1);
  if (!stored) throw templateUnavailable();
  const result:[Buffer,Buffer]=[Buffer.from(stored.firstPage,"base64"),Buffer.from(stored.secondPage,"base64")];
  approvedPages(result);
  return result;
}
