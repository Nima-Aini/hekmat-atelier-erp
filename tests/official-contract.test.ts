import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { migrateDatabase } from "@/db/migrate";
import { employees, studioProjectTypes, studioInstallments, auditLogs } from "@/db/schema";
import { getAtelierConfig, saveAtelierConfig, createPendingContract, approveContract, changeOfficialContractSerial } from "@/services/studio/finalWorkflow";
import { officialRange, persianDigits } from "@/lib/officialContract";
import { renderOfficialContract } from "@/lib/officialContractPrint";
import { toJalaliDate } from "@/lib/dateUtils";

const actor={employeeId:"c1710000-0000-4000-8000-000000000001", employeeName:"مدیر آزمایشی", permissions:new Set(["*"])};
const details={
  eventType:"عقد",eventEnd:"16:00",venueAddress:"فردیس خیابان نمونه",venuePhone:"02634111111",
  relativeAddress:"فردیس، خیابان آزمایشی",relativeMobile:"09123332222",
  photoStaff:"خانم",photoOrder:"عکس مراسم",photoPrice:"6000000",
  videoStaff:"آقا",videoPrice:"4000000",videoEvent:"مراسم آزمایشی",cameraFormat:"4K",cameraCount:"۲",outputFormat:"MP4",
  overtime:"0",firstMethod:"کارت‌خوان",secondMethod:"واریز",balanceMethod:"انتقال بانکی",balanceDate:toJalaliDate(new Date("2035-06-25T10:00:00Z")),
};
describe("official Fardis contracts",()=>{
  let projectTypeId:string, original:Record<string,unknown>|undefined, fixtureDir:string;
  const previousDir=process.env.ATELIER_OFFICIAL_TEMPLATE_DIR;
  beforeAll(async()=>{
    await migrateDatabase();
    original=await getAtelierConfig();
    fixtureDir=await mkdtemp(join(tmpdir(),"atelier-official-test-"));
    await Promise.all(["1.jpg","2.jpg"].map(name=>writeFile(join(fixtureDir,name),Buffer.from([0xff,0xd8,0xff,0xd9]))));
    process.env.ATELIER_OFFICIAL_TEMPLATE_DIR=fixtureDir;
    await db.insert(employees).values({id:actor.employeeId,code:"OFFICIAL-CONTRACT-TEST",name:actor.employeeName,mobile:"09000000063",status:"active"}).onConflictDoNothing();
    const [type]=await db.select({id:studioProjectTypes.id}).from(studioProjectTypes).where(eq(studioProjectTypes.code,"wedding"));
    projectTypeId=type.id;
    await saveAtelierConfig(actor,{...original, identity:{name:"آتلیه آزمایشی",officialManager:"مدیر نمونه",officialLicense:"۱۲۳۴۵",address:"فردیس، خیابان نمونه",phone:"02634111111"},contract:{officialStart:"۰۰۱۷",officialEnd:"۰۰۱۹"}});
  });
  afterAll(async()=>{
    if(original) await saveAtelierConfig(actor,original);
    if(previousDir===undefined) delete process.env.ATELIER_OFFICIAL_TEMPLATE_DIR;
    else process.env.ATELIER_OFFICIAL_TEMPLATE_DIR=previousDir;
    if(fixtureDir) await rm(fixtureDir,{recursive:true,force:true});
  });
  const draft=(n:string, input:unknown)=>createPendingContract(actor,{
    idempotencyKey:randomUUID(),projectTypeId,customerName:"مشتری آزمایشی",mobile:`090500000${n}`,
    customerDetails:{address:"کرج، خیابان نمونه"},contractDate:new Date("2035-06-01T10:00:00Z"),programDate:new Date("2035-06-20T08:30:00Z"),
    executionLocation:"تالار نمونه",items:[{title:"عکاسی و تصویربرداری",unitPrice:10_000_000}],officialDetails:input,
  });
  it("normalizes the exact four digit range and leaves legacy settings alone",()=>{
    expect(officialRange({contract:{numberPrefix:"CTR"}})).toBeNull();
    expect(persianDigits("0017")).toBe("۰۰۱۷");
    expect(officialRange({contract:{officialStart:"٠٠١٧",officialEnd:"۰۰۲۰"}})).toEqual({start:"0017",end:"0020"});
    expect(()=>officialRange({contract:{officialStart:"17",officialEnd:"0020"}})).toThrow();
  });
  it("blocks incomplete drafts before invoice or serial, allocates uniquely, persists snapshots and preserves retired serials",async()=>{
    const [bad,a,b,c] = await Promise.all([draft("01",{}),draft("02",details),draft("03",details),draft("04",details)]);
    expect(a.officialSerial).toBeNull();
    await expect(approveContract(actor,bad.id)).rejects.toThrow("نوع مراسم");
    delete process.env.ATELIER_OFFICIAL_TEMPLATE_DIR;
    await expect(approveContract(actor,a.id)).rejects.toThrow("قالب خصوصی");
    process.env.ATELIER_OFFICIAL_TEMPLATE_DIR=fixtureDir;
    const [aa,bb]=await Promise.all([approveContract(actor,a.id),approveContract(actor,b.id)]);
    expect([aa.officialSerial,bb.officialSerial].sort()).toEqual(["0017","0018"]);
    expect(aa.officialSnapshot).toMatchObject({studioName:"آتلیه آزمایشی",totalNumber:"۱۰۰٬۰۰۰٬۰۰۰",photoNumber:"۶۰٬۰۰۰٬۰۰۰",firstNumber:"۳۰٬۰۰۰٬۰۰۰",secondNumber:"۵۰٬۰۰۰٬۰۰۰"});
    expect((await approveContract(actor,aa.id)).officialSerial).toBe(aa.officialSerial);
    const plan=await db.select().from(studioInstallments).where(eq(studioInstallments.contractId,aa.id));
    expect(plan.map(p=>Number(p.amount)).sort((x,y)=>x-y)).toEqual([2000000,3000000,5000000]);
    await expect(changeOfficialContractSerial(actor,aa.id,bb.officialSerial,"آزمون شماره تکراری")).rejects.toThrow("قبلاً");
    await expect(changeOfficialContractSerial(actor,aa.id,"۰۰۱۹","اصلاح آزمایشی")).resolves.toEqual({serial:"0019"});
    await expect(changeOfficialContractSerial(actor,aa.id,aa.officialSerial,"شمارهٔ بازنشسته")).rejects.toThrow("قبلاً");
    await expect(approveContract(actor,c.id)).rejects.toThrow("تمام شده");
    const log=await db.select().from(auditLogs).where(and(eq(auditLogs.action,"ATELIER_OFFICIAL_SERIAL_CHANGED"),eq(auditLogs.entityId,aa.id)));
    expect(log).toHaveLength(1);
    const duplicate=await db.execute(sql`SELECT count(*)::int AS n FROM atelier_official_serial_history WHERE contract_id = ${aa.id}::uuid`);
    expect(duplicate.rows[0].n).toBe(2);
  });
  it("renders two interactive A3 sheets, encodes hostile input as inert text and keeps serial read-only",()=>{
    const html=renderOfficialContract({customerName:"<script>alert(1)</script>",contractDate:"۱۴۰۵/۰۹/۱۲"},"0017",["AA==","BB=="]);
    expect(html.match(/class="paper"/g)).toHaveLength(2);
    expect(html).toContain("@page{size:A3 portrait");
    expect(html).toContain("۰۰۱۷");
    expect(html).toContain("&lt;script&gt;alert(۱)&lt;/script&gt;");
    expect(html.match(/data-field="serial"[^>]+/)?.[0]).not.toContain("contenteditable");
  });
});
