import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { migrateDatabase } from "@/db/migrate";
import { employees, studioProjectTypes, studioInstallments, auditLogs, accounts, invoices, payments } from "@/db/schema";
import { getAtelierConfig, saveAtelierConfig, createPendingContract, approveContract, changeOfficialContractSerial, issueApprovedOfficialContract, correctOfficialPresentation, updateContract } from "@/services/studio/finalWorkflow";
import { contractCustomerFields } from "@/lib/contractCustomerFields";
import { officialRange, persianDigits } from "@/lib/officialContract";
import { renderOfficialContract, renderOfflineOfficialContract } from "@/lib/officialContractPrint";
import { readOfficialTemplate } from "@/services/studio/officialTemplate";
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
    await saveAtelierConfig(actor,{...original, identity:{name:"آتلیه آزمایشی",officialManager:"مدیر نمونه",address:"فردیس، خیابان نمونه",phone:"02634111111"},contract:{officialStart:"۰۰۱۷",officialEnd:"۰۰۱۹"}});
  });
  afterAll(async()=>{
    if(original) await saveAtelierConfig(actor,original);
    if(previousDir===undefined) delete process.env.ATELIER_OFFICIAL_TEMPLATE_DIR;
    else process.env.ATELIER_OFFICIAL_TEMPLATE_DIR=previousDir;
    if(fixtureDir) await rm(fixtureDir,{recursive:true,force:true});
  });
  const draft=(n:string, input:unknown)=>createPendingContract(actor,{
    idempotencyKey:randomUUID(),projectTypeId,customerName:"مشتری آزمایشی",mobile:`090500000${n}`,
    contractDate:new Date("2035-06-01T10:00:00Z"),programDate:new Date("2035-06-20T08:30:00Z"),
    executionLocation:"تالار نمونه",items:[{title:"عکاسی و تصویربرداری",unitPrice:10_000_000}],officialDetails:input,
  });
  it("normalizes the exact four digit range and leaves legacy settings alone",()=>{
    expect(officialRange({contract:{numberPrefix:"CTR"}})).toBeNull();
    expect(persianDigits("0017")).toBe("۰۰۱۷");
    expect(officialRange({contract:{officialStart:"٠٠١٧",officialEnd:"۰۰۲۰"}})).toEqual({start:"0017",end:"0020"});
    expect(()=>officialRange({contract:{officialStart:"17",officialEnd:"0020"}})).toThrow();
  });
  it("distinguishes an uninstalled template from a malformed asset even when the other page is absent",async()=>{
    const isolated=await mkdtemp(join(tmpdir(),"atelier-official-missing-"));
    process.env.ATELIER_OFFICIAL_TEMPLATE_DIR=isolated;
    try {
      await expect(readOfficialTemplate()).rejects.toMatchObject({code:"OFFICIAL_TEMPLATE_UNAVAILABLE"});
      await writeFile(join(isolated,"2.jpg"),Buffer.from([0xff,0xd8]));
      await expect(readOfficialTemplate()).rejects.toMatchObject({code:"OFFICIAL_TEMPLATE_INTEGRITY_FAILED"});
    } finally {
      process.env.ATELIER_OFFICIAL_TEMPLATE_DIR=fixtureDir;
      await rm(isolated,{recursive:true,force:true});
    }
  });
  it("approves without a template, preserves real installments and allows idempotent serial recovery",async()=>{
    const [bad,a,b,c] = await Promise.all([draft("01",{}),draft("02",details),draft("03",details),draft("04",details)]);
    expect(a.officialSerial).toBeNull();
    delete process.env.ATELIER_OFFICIAL_TEMPLATE_DIR;
    const ordinary = await approveContract(actor,bad.id);
    expect(ordinary).toMatchObject({ status: "signed", officialSerial: null });
    expect(ordinary.invoiceId).toBeTruthy();
    process.env.ATELIER_OFFICIAL_TEMPLATE_DIR=fixtureDir;
    const [aa,bb]=await Promise.all([approveContract(actor,a.id),approveContract(actor,b.id)]);
    expect([aa.officialSerial,bb.officialSerial].sort()).toEqual(["0017","0018"]);
    expect(aa.officialSnapshot?.license).toBe("");
    expect(aa.officialSnapshot).toMatchObject({studioName:"آتلیه آزمایشی",totalNumber:"۱۰۰٬۰۰۰٬۰۰۰",photoNumber:"۶۰٬۰۰۰٬۰۰۰",customerAddress:""});
    expect((await approveContract(actor,aa.id)).officialSerial).toBe(aa.officialSerial);
    const correction = {revision:aa.updatedAt.toISOString(), confirmed:true, reason:"اصلاح نگارشی",fields:{eventVenue:"تالار جدید",totalNumber:"۱"}};
    await expect(correctOfficialPresentation(actor,aa.id,{...correction,confirmed:false})).rejects.toThrow("تأیید");
    await expect(correctOfficialPresentation(actor,aa.id,correction)).resolves.toEqual({serial:aa.officialSerial});
    await expect(correctOfficialPresentation(actor,aa.id,{...correction,revision:"قديمي"})).rejects.toThrow("به‌روزرسانی");
    expect(await approveContract(actor,aa.id)).toMatchObject({
      invoiceId:aa.invoiceId, officialSerial:aa.officialSerial,
      officialSnapshot:{eventVenue:"تالار جدید",totalNumber:"۱۰۰٬۰۰۰٬۰۰۰"},
    });
    const plan=await db.select().from(studioInstallments).where(eq(studioInstallments.contractId,aa.id));
    expect(plan).toHaveLength(0);
    expect(aa.officialSnapshot?.firstNumber).toBeUndefined();
    expect(aa.officialSnapshot?.printWarnings).toContain("شرایط پیش‌چاپ‌شده");
    await expect(changeOfficialContractSerial(actor,aa.id,bb.officialSerial,"آزمون شماره تکراری")).rejects.toThrow("قبلاً");
    await expect(changeOfficialContractSerial(actor,aa.id,"۰۰۱۹","اصلاح آزمایشی")).resolves.toEqual({serial:"0019"});
    await expect(changeOfficialContractSerial(actor,aa.id,aa.officialSerial,"شمارهٔ بازنشسته")).rejects.toThrow("قبلاً");
    const issuedBeforeAmendment = await approveContract(actor, aa.id);
    const { applyContractAmendment, listContractAmendments } = await import("@/services/studio/contractAmendment");
    const { getOfficialContractForPrint, listOfficialContractArchive } = await import("@/services/studio/finalWorkflow");
    await applyContractAmendment(actor, aa.id, {
      expectedRevision: issuedBeforeAmendment.updatedAt.toISOString(), requestKey: randomUUID(), reason: "اصلاح مبلغ سند ساختگی",
      items: issuedBeforeAmendment.items.map(item => ({ itemId: item.id, quantity: item.quantity, unitPrice: "11000000.00" })),
      discountAmount: "0.00", expectedDeposit: "0.00",
    });
    const archive = await listOfficialContractArchive(actor, aa.id);
    expect(archive.current.snapshot).toMatchObject({ totalNumber: "۱۱۰٬۰۰۰٬۰۰۰", eventVenue: "تالار جدید" });
    const priorSnapshot = archive.revisions.find(row => row.serial === "0019" && row.snapshot.totalNumber === "۱۰۰٬۰۰۰٬۰۰۰");
    expect(priorSnapshot).toBeDefined();
    await expect(getOfficialContractForPrint(actor, aa.id, priorSnapshot!.revisionId)).resolves.toMatchObject({
      serial: "0019", snapshot: { totalNumber: "۱۰۰٬۰۰۰٬۰۰۰", eventVenue: "تالار جدید" },
    });
    const amendmentHistory = await listContractAmendments(actor, aa.id);
    expect(amendmentHistory.amendments[0].officialRevisionId).toBeTruthy();
    await expect(getOfficialContractForPrint(actor, aa.id, amendmentHistory.amendments[0].officialRevisionId!)).resolves.toMatchObject({
      serial: "0019", snapshot: { totalNumber: "۱۱۰٬۰۰۰٬۰۰۰", eventVenue: "تالار جدید" },
    });
    expect(await approveContract(actor,c.id)).toMatchObject({status:"signed",officialSerial:null});
    const settings = await getAtelierConfig();
    await saveAtelierConfig(actor, {...settings,contract:{officialStart:"0020",officialEnd:"0020"}});
    const { saveContractInstallments } = await import("@/services/studio/financeCenter");
    const dates = ["2035-06-10T08:30:00.000Z", "2035-06-25T10:00:00.000Z"];
    await applyContractAmendment(actor, bad.id, {
      expectedRevision: ordinary.updatedAt.toISOString(), requestKey: randomUUID(), reason: "بیعانه توافقی ساختگی",
      items: ordinary.items.map(item => ({ itemId: item.id, quantity: item.quantity, unitPrice: item.unitPrice })),
      discountAmount: "0.00", expectedDeposit: "3000000.00", paymentPlan: { expectedDeposit: "3000000.00", dueDates: dates },
    });
    const previousInstallments = await db.select().from(studioInstallments).where(eq(studioInstallments.contractId, bad.id))
      .orderBy(studioInstallments.position);
    await saveContractInstallments(actor, bad.id, previousInstallments.map((row, index) => ({
      id: row.id, amount: index === 0 ? "5000000.00" : "2000000.00", dueDate: dates[index],
    })));
    const issued = await issueApprovedOfficialContract(actor,bad.id);
    expect(issued).toEqual({serial:"0020"});
    expect(await issueApprovedOfficialContract(actor,bad.id)).toEqual(issued);
    const issuedContract = await approveContract(actor,bad.id);
    expect(issuedContract.invoiceId).toBe(ordinary.invoiceId);
    expect(issuedContract.officialSnapshot?.firstNumber).toBeUndefined();
    expect(issuedContract.officialSnapshot?.printWarnings).toContain("شرایط پیش‌چاپ‌شده");
    expect(await db.select().from(payments).where(eq(payments.invoiceId, ordinary.invoiceId!))).toHaveLength(0);
    const log=await db.select().from(auditLogs).where(and(eq(auditLogs.action,"ATELIER_OFFICIAL_SERIAL_CHANGED"),eq(auditLogs.entityId,aa.id)));
    expect(log).toHaveLength(1);
    const duplicate=await db.execute(sql`SELECT count(*)::int AS n FROM atelier_official_serial_history WHERE contract_id = ${aa.id}::uuid`);
    expect(duplicate.rows[0].n).toBe(2);
  });
  it("enforces visible required customer fields at approval and preserves hidden custom values", async () => {
    const config = await getAtelierConfig();
    const key = "customer_00000000000000000000000000000001";
    const contract = { officialStart: "0030", officialEnd: "0035" };
    const custom = { key, label: "شیوهٔ ارتباط", type: "select", options: ["پیامک", "تماس"], visible: true, required: true };
    const fields = contractCustomerFields({}).map(field => field.key === "address"
      ? { ...field, label: "نشانی پرونده", required: true, visible: false }
      : field);
    await saveAtelierConfig(actor, {...config, contract: {...contract, customerFields:[...fields, custom]}});
    const pending = await draft("05", {});
    await expect(approveContract(actor,pending.id)).rejects.toThrow("شیوهٔ ارتباط");
    const updated = await updateContract(actor,pending.id,{customerDetails:{[key]:"پیامک",address:"نباید ذخیره شود"}});
    expect(updated.customerDetails).toMatchObject({ address:null, [key]:"پیامک" });
    await saveAtelierConfig(actor, {...config, contract: {...contract, customerFields:[...fields, {...custom,label:"راه تماس",visible:false}]}});
    const hidden = await updateContract(actor,pending.id,{customerDetails:{[key]:"",address:"نباید ذخیره شود"}});
    expect(hidden.customerDetails).toMatchObject({ address:null, [key]:"پیامک" });
    await saveAtelierConfig(actor, {...config, contract: {...contract, customerFields:[...fields, {...custom,label:"راه تماس"}]}});
    expect(await approveContract(actor,pending.id)).toMatchObject({ status:"signed", customerDetails:{[key]:"پیامک"} });
    await saveAtelierConfig(actor, {...config, contract: {...contract, customerFields: [...fields.map(field =>
      field.key === "address" ? {...field, visible:true,required:true} : field), {...custom,visible:false}]}});
    await expect(approveContract(actor,pending.id)).resolves.toMatchObject({status:"signed"});
    await expect(approveContract(actor,(await draft("06", {})).id)).rejects.toThrow("نشانی پرونده");
  });

  it("posts a 25% receipt and three actual installments for a same-day overnight contract", async () => {
    const config = await getAtelierConfig();
    await saveAtelierConfig(actor, {...config, contract: {...(config.contract as object), officialStart:"0040",officialEnd:"0042",
      customerFields: contractCustomerFields({})}});
    const contractDate = new Date("2035-09-10T16:30:00Z");
    const dates = ["2035-09-10T17:00:00.000Z", "2035-09-14T05:30:00.000Z", "2035-09-20T05:30:00.000Z"];
    const draft = await createPendingContract(actor,{
      idempotencyKey:randomUUID(), projectTypeId, customerName:"مشتری شبانه", mobile:"09050000007",
      contractDate, programDate:contractDate, executionLocation:"تالار",
      items:[{title:"عکاسی",unitPrice:10_000_000}], officialDetails:{eventEnd:"۰۲:۰۰",weddingType:"عقد",overtime:"۰"},
      proposedPaymentPlan:{expectedDeposit:"2500000.00",dueDates:dates},
    });
    const [account] = await db.insert(accounts).values({code:`OFFICIAL-${randomUUID()}`,name:"صندوق آزمایش قرارداد رسمی",type:"cash"}).returning();
    const approved = await approveContract(actor,draft.id,{
      expectedRevision:draft.updatedAt.toISOString(), receipt:{amount:"2500000.00",accountId:account.id,method:"cash"},
    });
    if (!approved.invoiceId) throw new Error("Missing test invoice");
    const [invoice] = await db.select().from(invoices).where(eq(invoices.id,approved.invoiceId));
    expect(invoice.balanceDue).toBe("7500000.00");
    expect((await approveContract(actor,draft.id)).invoiceId).toBe(approved.invoiceId);
    const receipts = await db.select().from(payments).where(eq(payments.invoiceId,approved.invoiceId));
    expect(receipts.map(receipt => receipt.amount)).toEqual(["2500000.00"]);
    expect(approved.officialSnapshot).toMatchObject({eventEnd:"02:00", weddingType:"عقد",overtimeNumber:"۰"});
    expect(approved.officialSnapshot?.printWarnings).toContain("پایان مراسم در روز بعد است.");
    expect(approved.officialSnapshot?.printWarnings).toContain("برنامه پرداخت این قرارداد");
    for (const slot of ["firstNumber", "secondNumber", "balanceNumber", "firstDate", "secondDate", "balanceDate"]) {
      expect(approved.officialSnapshot?.[slot]).toBeUndefined();
    }
    const rows = await db.select().from(studioInstallments).where(eq(studioInstallments.contractId,draft.id));
    expect(rows.sort((a,b) => a.position - b.position).map(row => [row.amount,row.dueDate.toISOString()])).toEqual([
      ["2500000.00",dates[0]], ["2500000.00",dates[1]], ["2500000.00",dates[2]],
    ]);
  });

  it("renders two interactive A3 sheets, encodes hostile input as inert text and keeps serial read-only",()=>{
    const html=renderOfficialContract({customerName:"<script>alert(1)</script>",contractDate:"۱۴۰۵/۰۹/۱۲"},"0017",["AA==","BB=="]);
    expect(html.match(/class="paper"/g)).toHaveLength(2);
    expect(html).toContain("@page{size:A3 portrait");
    expect(html).toContain("۰۰۱۷");
    expect(html).toContain("&lt;script&gt;alert(۱)&lt;/script&gt;");
    expect(html.match(/data-field="serial"[^>]+/)?.[0]).not.toContain("contenteditable");
  });

  it("renders a selected offline revision without editable fields or links and rejects unsupported print data", () => {
    const snapshot = { templateVersion: "fardis-v1", customerName: "نسخهٔ جدید", customerAddress: "<b>متن ثابت</b>" };
    const images = ["AA==", "BB=="] as const;
    const previous = renderOfflineOfficialContract({ ...snapshot, customerName: "نسخهٔ قبلی" }, "0017", images);
    const selected = renderOfflineOfficialContract(snapshot, "0018", images);
    expect(previous).toContain("نسخهٔ قبلی");
    expect(selected).toContain("نسخهٔ جدید");
    expect(selected).toContain("۰۰۱۸");
    expect(selected).not.toContain("نسخهٔ قبلی");
    expect(selected).toContain("&lt;b&gt;متن ثابت&lt;/b&gt;");
    expect(selected).toContain("connect-src 'none'");
    expect(selected).not.toMatch(/contenteditable=|<a\b|id="download"/);
    expect(() => renderOfflineOfficialContract({ ...snapshot, templateVersion: "unknown" }, "0018", images)).toThrow();
    expect(() => renderOfflineOfficialContract(snapshot, "0018", ['AA="', "BB=="])).toThrow();
    expect(() => renderOfflineOfficialContract(snapshot, "18", images)).toThrow();
  });
});
