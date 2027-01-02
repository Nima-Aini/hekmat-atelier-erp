import { createQuickStudioCustomer, listStudioCustomers, updateStudioCustomer } from "../src/services/studio/customerService";
import { contractCustomerFields } from "../src/lib/contractCustomerFields";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, pool } from "../src/db";
import { migrateDatabase } from "../src/db/migrate";
import {
  accountBalanceAdjustments, accounts, atelierExpenseSources, auditLogs, customers, employeeProjectAssignments, employees, payments, equipmentReservations, expenses, invoiceItems, invoices, rentalEquipment,
  studioProjects,
  studioCalendarEvents, studioContractItems, studioContracts, studioCustomers, studioDailyVisits, studioEquipment,
  studioInstallmentAllocations, studioInstallments, studioPersonnel, studioPlanningPersonnel, studioProjectPayments, studioProjectTypes, studioReservations,
} from "../src/db/schema";
import type { EmployeeContext } from "../src/services/access";
import {
  getAtelierConfig, saveAtelierConfig, addRentalRequirement, approveContract, assignEquipmentToItem, assignPersonnelToItem,
  completeReservation, convertReservationToDailyVisit, createPendingContract, getPlanning, listDailyVisits, listReservations,
  markRentalAsRented, saveDailyVisit, saveReservation, saveProjectType, getContractById, updateContract, updatePersonnelAssignment, deletePersonnelAssignment,
  updateEquipmentAssignment, deleteEquipmentAssignment, listOfficialContractRevisions,
  listOfficialContractArchive, getOfficialContractForPrint,
} from "../src/services/studio/finalWorkflow";
import { getFinalCalendar, getFinalDashboard, getFinalNotifications, listContractCustomers, setNotificationArchived } from "../src/services/studio/finalInsights";
import { createOfficialRevision } from "../src/services/studio/officialContract";
import { renderOfficialContract } from "../src/lib/officialContractPrint";
import { parseDashboardRange } from "../src/lib/dashboardRange";
import { toBusinessGregorianDateString } from "../src/lib/dateUtils";
import { createStudioEquipment } from "../src/services/studio/equipmentService";
import { createStudioPersonnel } from "../src/services/studio/personnelService";
import { adjustAtelierAccountBalance, getAtelierFinanceCenter, payAtelierInstallment, recordAtelierReceipt, saveContractInstallments, updateContractFinance } from "../src/services/studio/financeCenter";

const actorId = "c7000000-0000-4000-8000-000000000001";
const actor: EmployeeContext = { employeeId: actorId, employeeName: "مدیر تست جریان نهایی", permissions: new Set(["*"]) };
const tomorrow = () => new Date(Date.now() + 36 * 60 * 60 * 1000);

describe("Final Iranian atelier workflow", () => {
  let typeId = "";
  let accountId = "";
  let contract: any;

  let original: Record<string, unknown>;
  afterAll(async () => {
    if (original) await saveAtelierConfig(actor, { ...original, contract: {
      ...(original.contract as object), customerFields: contractCustomerFields(original),
    } });
  });

  beforeAll(async () => {
    await migrateDatabase();
    await db.insert(employees).values({ id: actorId, code: "FINAL-ATELIER-OWNER", name: actor.employeeName, mobile: "09000000017", status: "active" }).onConflictDoNothing();
    original = await getAtelierConfig();
    // This suite exercises an atelier that explicitly collects extended profile and finance fields.
    const enabled = new Set(["phone","city","email","groomName","brideName","contactPersonRole","socialMedia","socialConsent","paymentTermsDays","creditLimit"]);
    await saveAtelierConfig(actor, { ...original, contract: {
      ...(original.contract as object),
      customerFields: contractCustomerFields({}).map(field => ({ ...field, visible: enabled.has(field.key) })),
    } });
    const [type] = await db.select().from(studioProjectTypes).where(eq(studioProjectTypes.code, "wedding")).limit(1);
    typeId = type.id;
    accountId = randomUUID();
    await db.insert(accounts).values({ id: accountId, code: `FINAL-${Date.now()}`, name: "حساب دریافت قرارداد نهایی", type: "bank", balance: "500000000", status: "active" });
  });


  it("keeps an immutable before/after revision for official presentation corrections", () => {
    const previous = { studioName: "آتلیه قدیم", totalNumber: "۱۰۰٬۰۰۰" };
    const next = { ...previous, studioName: "آتلیه جدید" };
    const revision = createOfficialRevision({
      serial: "0101",
      previousSnapshot: previous,
      nextSnapshot: next,
      changedFields: ["studioName"],
      reason: "اصلاح نام",
      previousUpdatedAt: "2027-01-01T10:00:00.000Z",
    });
    expect(revision).toMatchObject({
      schema: "atelier-official-revision-v1",
      serial: "0101",
      previousUpdatedAt: "2027-01-01T10:00:00.000Z",
      changedFields: ["studioName"],
      previousSnapshot: { studioName: "آتلیه قدیم" },
      nextSnapshot: { studioName: "آتلیه جدید" },
    });
    expect(revision.previousSnapshot).not.toBe(revision.nextSnapshot);
    previous.studioName = "دستکاری بیرونی";
    next.studioName = "مقدار بعدی";
    expect(revision.previousSnapshot.studioName).toBe("آتلیه قدیم");
    expect(revision.nextSnapshot.studioName).toBe("آتلیه جدید");
    expect(() => ((revision.previousSnapshot as Record<string, unknown>).studioName = "تغییر مستقیم")).toThrow();
  });

  it("creates a pending typed contract with canonical server-side financial values and no duplicate client", async () => {
    const mobile = `0914${Date.now().toString().slice(-7)}`;
    const date = tomorrow();
    contract = await createPendingContract(actor, {
      idempotencyKey: randomUUID(), projectTypeId: typeId, customerName: "احمد و سارا", mobile,
      contractDate: new Date(), programDate: date, programEndDate: new Date(+date + 5 * 3600000), executionLocation: "باغ تست",
      typeMetadata: { brideName: "سارا", groomName: "احمد", venue: "باغ تست" },
      customerDetails: { city: "تبریز", email: "atelier-test@example.invalid", groomName: "احمد", brideName: "سارا", contactPersonRole: "self", socialMedia: "@atelier_test", socialConsent: true, paymentTermsDays: 15, creditLimit: "500000" },
      items: [{ title: "عکاسی", quantity: 1, unitPrice: 60_000_000 }, { title: "فیلمبرداری", quantity: 1, unitPrice: 30_000_000 }, { title: "پهپاد", quantity: 1, unitPrice: 10_000_000 }],
      discountAmount: 10_000_000,
      paidAmount: 30_000_000, paymentAccountId: accountId,
    });
    expect(contract).toMatchObject({ status: "draft", itemsTotal: 100_000_000, totalAmount: "90000000.00", paidAmount: 30_000_000, remainingAmount: 60_000_000 });
    expect(contract.typeMetadata).toMatchObject({ brideName: "سارا", groomName: "احمد" });
    expect(contract.items).toHaveLength(3);
    expect(contract.customerDetails).toMatchObject({ city: "تبریز", email: "atelier-test@example.invalid", groomName: "احمد", socialConsent: true, paymentTermsDays: 15, creditLimit: "500000.00" });
    expect((contract.typeMetadata as { __customerEnteredKeys: string[] }).__customerEnteredKeys).toEqual(expect.arrayContaining(["city", "email", "groomName"]));

    const replay = await createPendingContract(actor, { idempotencyKey: contract.idempotencyKey, projectTypeId: typeId, customerName: "تکراری", mobile, programDate: date, items: [{ title: "تکراری", unitPrice: 1 }] });
    expect(replay.id).toBe(contract.id);
    await expect(createPendingContract(actor, {
      idempotencyKey: randomUUID(), projectTypeId: typeId, customerName: "تخفیف نامعتبر", mobile: `0917${Date.now().toString().slice(-7)}`,
      programDate: date, items: [{ title: "آیتم", unitPrice: 1_000_000 }], discountAmount: 1_000_001,
    })).rejects.toThrow("بیشتر از جمع آیتم‌ها");
    expect(await db.select().from(customers).where(eq(customers.mobile, mobile))).toHaveLength(1);
    expect(await db.select().from(studioCustomers).where(eq(studioCustomers.id, contract.customer.studioCustomerId))).toHaveLength(1);
    await expect(createPendingContract(actor, { idempotencyKey: randomUUID(), projectTypeId: typeId, customerName: "نام متفاوت", mobile, programDate: tomorrow(), items: [{ title: "خدمت", unitPrice: 1000 }] })).rejects.toThrow("نام دیگری");
  });

  it("does not silently assign Tehran or a contact role to a new contract customer", async () => {
    const row = await createPendingContract(actor, { idempotencyKey: randomUUID(), projectTypeId: typeId, customerName: "مشتری بدون نشانی", mobile: `0916${Date.now().toString().slice(-7)}`, programDate: tomorrow(), items: [{ title: "خدمت", unitPrice: 1000 }] });
    expect(row.customerDetails.city).toBeNull();
    expect(row.customerDetails.latitude).toBeNull();
    expect(row.customerDetails.longitude).toBeNull();
    expect(row.customerDetails.contactPersonRole).toBeNull();
    expect(row.customerDetails.paymentTermsDays).toBeNull();
    expect(row.customerDetails.creditLimit).toBeNull();
    expect((row.typeMetadata as { __customerEnteredKeys: string[] }).__customerEnteredKeys).toEqual([]);
  });

  it("keeps typed and required project fields configurable without erasing historical contracts", async () => {
    const title = `نوع آزمون ${randomUUID()}`;
    const type = await saveProjectType(actor, { title, fieldSchema: [{ key: "guestCount", label: "تعداد مهمان", type: "number", required: true }, { key: "ceremonyTime", label: "ساعت مراسم", type: "time", required: false }] });
    const base = { idempotencyKey: randomUUID(), projectTypeId: type.id, customerName: "مشتری فیلد پویا", mobile: `0915${Date.now().toString().slice(-7)}`, programDate: tomorrow(), items: [{ title: "خدمت", unitPrice: 1000 }] };
    await expect(createPendingContract(actor, base)).rejects.toThrow("تعداد مهمان");
    const created = await createPendingContract(actor, { ...base, typeMetadata: { guestCount: "80", ceremonyTime: "18:30" } });
    expect(created.typeMetadata).toMatchObject({ guestCount: "80" });
    expect((created.typeMetadata as { __fieldDefinitions: unknown[] }).__fieldDefinitions).toEqual(expect.arrayContaining([expect.objectContaining({ key: "guestCount", type: "number", required: true })]));
    // Simulate a contract created before definition snapshots existed.
    await db.update(studioContracts).set({ typeMetadata: { guestCount: "80", ceremonyTime: "18:30" } }).where(eq(studioContracts.id, created.id));
    await saveProjectType(actor, { title, fieldSchema: [{ key: "guestCount", label: "تعداد مهمان امروز", type: "time", required: false }, { key: "ceremonyTime", label: "ساعت شروع", type: "time", required: true }] }, type.id);
    const backfilled = await getContractById(created.id);
    expect(backfilled.typeMetadata).toMatchObject({ __fieldLabels: { guestCount: "تعداد مهمان" } });
    await expect(updateContract(actor, created.id, { typeMetadata: { guestCount: "90" } })).resolves.toMatchObject({ typeMetadata: { guestCount: "90" } });
    await saveProjectType(actor, { title, fieldSchema: [{ key: "ceremonyTime", label: "ساعت شروع", type: "time", required: true }] }, type.id);
    const historical = await getContractById(created.id);
    expect(historical.typeMetadata).toMatchObject({ guestCount: "90", __fieldLabels: { guestCount: "تعداد مهمان" } });
    const updated = await updateContract(actor, created.id, { notes: "ویرایش بدون حذف فیلد قدیمی" });
    expect(updated.typeMetadata).toMatchObject({ guestCount: "90", ceremonyTime: "18:30" });
  });

  it("edits pending data without losing payment metadata, then approves idempotently", async () => {
    const updated = await updateContract(actor, contract.id, { customerName: "احمد و سارا ویرایش", mobile: contract.customer.mobile, notes: "ویرایش تست", typeMetadata: { ceremonyNotes: "نور کم" } });
    expect(updated.typeMetadata).toMatchObject({ ceremonyNotes: "نور کم", paymentDraft: { accountId } });
    expect(updated.customer.name).toBe("احمد و سارا ویرایش");
    const updatedDetails = await updateContract(actor, contract.id, { customerDetails: { city: "شیراز", phone: "0710000000" }, typeMetadata: { paymentDraft: null } });
    expect(updatedDetails.customerDetails).toMatchObject({ city: "شیراز", phone: "0710000000" });
    expect(updatedDetails.typeMetadata).toMatchObject({ paymentDraft: { accountId } });
    const contractOnlyActor: EmployeeContext = { ...actor, permissions: new Set(["studio.contract.manage"]) };
    await expect(updateContract(contractOnlyActor, contract.id, { customerDetails: { creditLimit: "900000" } })).rejects.toThrow("دسترسی همهٔ پروژه‌های مرتبط");
    const approved = await approveContract(actor, contract.id);
    const replay = await approveContract(actor, contract.id);
    expect(approved.status).toBe("signed");
    expect(replay.invoiceId).toBe(approved.invoiceId);
    expect(approved.paidAmount).toBe(30_000_000);
    expect(approved.remainingAmount).toBe(60_000_000);
    expect(approved.discountAmount).toBe("10000000.00");
    expect(await db.select().from(invoices).where(eq(invoices.id, approved.invoiceId!))).toHaveLength(1);
    expect(await db.select().from(studioCalendarEvents).where(eq(studioCalendarEvents.contractId, approved.id))).toHaveLength(1);
    await expect(updateContract(actor, contract.id, { items: [{ title: "تغییر غیرمجاز", unitPrice: 1 }] })).rejects.toThrow("تأییدشده");
    contract = approved;
  });

  it("previews contract credit from posted receipts without posting a refund or changing the invoice", async () => {
    const { previewAmendmentAmounts, amendmentAmounts } = await import("../src/services/studio/contractAmendment");
    const proposal = { items: [{ quantity: "2.50", unitPrice: "10000000" }], discountAmount: "5000000", expectedDeposit: "1000000" };
    const snapshot = () => db.select().from(invoices).where(eq(invoices.id, contract.invoiceId!));
    const before = await snapshot();
    await expect(previewAmendmentAmounts({ ...actor, permissions: new Set(["studio.finance.view"]) }, contract.id, proposal)).rejects.toMatchObject({ status: 403 });
    expect(await previewAmendmentAmounts(actor, contract.id, proposal)).toMatchObject({
      previous: "90000000.00", subtotal: "25000000.00", total: "20000000.00", difference: "-70000000.00",
      received: "30000000.00", credit: "10000000.00", outstanding: "0.00", expectedDeposit: "1000000.00",
    });
    const increase = { ...proposal, items: [{ quantity: "10", unitPrice: "10000000" }] };
    expect(await previewAmendmentAmounts(actor, contract.id, increase)).toMatchObject({
      difference: "5000000.00", credit: "0.00", outstanding: "65000000.00",
    });
    expect(await snapshot()).toEqual(before);
    expect(amendmentAmounts("1", [], proposal).outstanding).toBe("20000000.00");
    expect(amendmentAmounts("20000000", ["10000000", "10000000"], proposal).outstanding).toBe("0.00");
    expect(() => amendmentAmounts("1", [], { ...proposal, expectedDeposit: "20000000.01" })).toThrow();
    expect(() => amendmentAmounts("1", [], { ...proposal, items: [{ quantity: "0.01", unitPrice: "0.01" }], discountAmount: "0", expectedDeposit: "0" })).toThrow();
  });

  it("applies an approved amendment atomically and idempotently without creating a receipt", async () => {
    const { applyContractAmendment, listContractAmendments, previewAmendmentAmounts } = await import("../src/services/studio/contractAmendment");
    const draft = await createPendingContract(actor, {
      idempotencyKey: randomUUID(), projectTypeId: typeId, customerName: "اصلاحیه ساختگی",
      mobile: `0917${Date.now().toString().slice(-7)}`, programDate: tomorrow(),
      items: [{ title: "خدمت اولیه", quantity: 1, unitPrice: 1_000_000 }],
      paidAmount: 0,
    });
    const approved = await approveContract(actor, draft.id);
    await db.update(invoices).set({ status: "corrected" }).where(eq(invoices.id, approved.invoiceId!));
    const [before] = await db.select().from(invoices).where(eq(invoices.id, approved.invoiceId!));
    const [current] = await db.select().from(studioContracts).where(eq(studioContracts.id, draft.id));
    const input = {
      expectedRevision: current.updatedAt.toISOString(), reason: "اصلاح قیمت خدمت ساختگی",
      requestKey: `amendment-${randomUUID()}`,
      items: [{ itemId: approved.items[0].id, title: "خدمت اصلاح‌شده", quantity: "2.00", unitPrice: "600000.00" }],
      discountAmount: "200000.00", expectedDeposit: "0.00",
      paymentPlan: { expectedDeposit: "0.00", dueDates: ["2030-01-01T10:00:00.000Z", "2030-02-01T10:00:00.000Z"] },
    };
    for (const permission of ["studio.contract.manage", "studio.finance.manage"]) {
      const limited = { ...actor, permissions: new Set([permission]) };
      await expect(applyContractAmendment(limited, draft.id, input)).rejects.toMatchObject({ status: 403 });
    }
    const invoiceLine = eq(invoiceItems.invoiceId, approved.invoiceId!);
    await db.update(invoiceItems).set({ lineTotal: "999999.00" }).where(invoiceLine);
    await expect(previewAmendmentAmounts(actor, draft.id, input)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("اقلام فاکتور") });
    await expect(applyContractAmendment(actor, draft.id, input)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("اقلام فاکتور") });
    expect(await db.select().from(invoiceItems).where(invoiceLine)).toMatchObject([{ lineTotal: "999999.00" }]);
    await db.update(invoiceItems).set({ lineTotal: "1000000.00" }).where(invoiceLine);
    await expect(previewAmendmentAmounts(actor, draft.id, input)).resolves.toMatchObject({
      invoiceId: approved.invoiceId, installmentChanges: {
        previous: [], blocker: null,
        proposed: input.paymentPlan.dueDates.map(dueDate => ({ dueDate, amount: "500000.00" })),
      },
    });
    const mismatchedDeposit = { ...input, paymentPlan: { ...input.paymentPlan, expectedDeposit: "1.00" } };
    await expect(previewAmendmentAmounts(actor, draft.id, mismatchedDeposit)).rejects.toMatchObject({ status: 422 });
    await expect(applyContractAmendment(actor, draft.id, mismatchedDeposit)).rejects.toMatchObject({ status: 422 });
    const preview = await previewAmendmentAmounts(actor, draft.id, input);
    const confirmed = { ...input, confirmationSnapshot: preview.confirmationSnapshot };
    await expect(applyContractAmendment(actor, draft.id, {
      ...confirmed, discountAmount: "100000.00",
    })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("پیش‌نمایش تازه") });
    const results = await Promise.all([applyContractAmendment(actor, draft.id, confirmed), applyContractAmendment(actor, draft.id, confirmed)]);
    expect(results.map(result => result.idempotent).sort()).toEqual([false, true]);
    const result = results.find(item => !item.idempotent);
    expect(result).toMatchObject({ idempotent: false, total: "1000000.00", received: "0.00", outstanding: "1000000.00", installmentCount: 2 });
    const replay = await applyContractAmendment(actor, draft.id, confirmed);
    expect(replay.idempotent).toBe(true);
    const [amendedContract] = await db.select().from(studioContracts).where(eq(studioContracts.id, draft.id));
    expect(amendedContract.typeMetadata).toMatchObject({ __paymentPlan: input.paymentPlan });
    const [after] = await db.select().from(invoices).where(eq(invoices.id, approved.invoiceId!));
    expect(after.status).toBe("corrected");
    expect(after.paidAmount).toBe(before.paidAmount);
    expect(after.grandTotal).toBe("1000000.00");
    expect(after.balanceDue).toBe("1000000.00");
    const lines = await db.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, approved.invoiceId!));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ productNameSnapshot: "خدمت اصلاح‌شده", unitPrice: "600000.00", lineTotal: "1200000.00" });
    expect(after.subtotal).toBe(lines[0].lineTotal);
    expect(await db.select().from(studioContractItems).where(eq(studioContractItems.contractId, draft.id))).toMatchObject([
      { id: approved.items[0].id, title: "خدمت اصلاح‌شده", quantity: "2.00", unitPrice: "600000.00" },
    ]);
    expect((await db.select().from(studioInstallments).where(eq(studioInstallments.contractId, draft.id))).length).toBe(2);
    expect((await db.select().from(payments).where(eq(payments.invoiceId, approved.invoiceId!))).length).toBe(0);
    const events = await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, draft.id), eq(auditLogs.action, "ATELIER_CONTRACT_AMENDED")));
    expect(events).toHaveLength(1);
    const history = await listContractAmendments(actor, draft.id);
    expect(history).toMatchObject({ hasMore: false, amendments: [{
      reason: input.reason, previous: "1000000.00", next: "1000000.00", received: "0.00",
      invoiceId: approved.invoiceId,
      previousInvoiceItems: [{ title: "خدمت اولیه", total: "1000000.00" }],
      updatedInvoiceItems: [{ title: "خدمت اصلاح‌شده", total: "1200000.00" }],
    }] });
    expect(history.amendments[0]).not.toHaveProperty("requestKey");
    expect(events[0].details).toMatchObject({
      previousInvoiceItems: [{ productNameSnapshot: "خدمت اولیه", lineTotal: "1000000.00" }],
      updatedInvoiceItems: [{ productNameSnapshot: "خدمت اصلاح‌شده", lineTotal: "1200000.00" }],
    });
  });

  it("exposes excess receipts as scoped customer credit and keeps the original payment through subsequent amendments", async () => {
    const { applyContractAmendment, previewAmendmentAmounts } = await import("../src/services/studio/contractAmendment");
    const draft = await createPendingContract(actor, {
      idempotencyKey: randomUUID(), projectTypeId: typeId, customerName: "اعتبار ساختگی",
      mobile: "09000000871", programDate: tomorrow(),
      items: [{ title: "خدمت اعتباری", quantity: 1, unitPrice: 1_000_000 }],
      paidAmount: 600_000, paymentAccountId: accountId,
    });
    const approved = await approveContract(actor, draft.id);
    const invoiceId = approved.invoiceId!;
    const originalReceipts = await db.select().from(payments).where(eq(payments.invoiceId, invoiceId));
    expect(originalReceipts).toHaveLength(1);
    const [accountBefore] = await db.select({ balance: accounts.balance }).from(accounts).where(eq(accounts.id, accountId));
    const amend = async (unitPrice: string) => {
      const proposal = { items: [{ itemId: approved.items[0].id, quantity: "1.00", unitPrice }],
        discountAmount: "0.00", expectedDeposit: "0.00" };
      const preview = await previewAmendmentAmounts(actor, approved.id, proposal);
      await applyContractAmendment(actor, approved.id, { ...proposal, expectedRevision: preview.revision,
        confirmationSnapshot: preview.confirmationSnapshot, requestKey: randomUUID(), reason: "آزمون اعتبار مشتری" });
      return preview;
    };
    expect(await amend("400000.00")).toMatchObject({ received: "600000.00", outstanding: "0.00", credit: "200000.00" });
    const [settled] = await db.select().from(invoices).where(eq(invoices.id, invoiceId));
    expect(settled).toMatchObject({ paidAmount: "600000.00", balanceDue: "0.00", paymentStatus: "paid", settlementDate: expect.any(Date) });
    const finance = await getAtelierFinanceCenter(null);
    expect(finance.contractFinance.find(row => row.id === approved.id)).toMatchObject({ creditAmount: "200000.00" });
    expect(finance.receivables.some(row => row.contractId === approved.id)).toBe(false);
    expect((await getAtelierFinanceCenter([randomUUID()])).contractFinance.some(row => row.id === approved.id)).toBe(false);
    expect(await amend("800000.00")).toMatchObject({ received: "600000.00", outstanding: "200000.00", credit: "0.00" });
    const [reopened] = await db.select().from(invoices).where(eq(invoices.id, invoiceId));
    expect(reopened).toMatchObject({ paidAmount: "600000.00", balanceDue: "200000.00", paymentStatus: "partial", settlementDate: null });
    expect((await getAtelierFinanceCenter(null)).receivables).toContainEqual(expect.objectContaining({ contractId: approved.id, amount: 200000 }));
    expect(await db.select().from(payments).where(eq(payments.invoiceId, invoiceId))).toEqual(originalReceipts);
    expect(await db.select({ balance: accounts.balance }).from(accounts).where(eq(accounts.id, accountId))).toEqual([accountBefore]);
  });

  it("blocks amendment when installment allocations or active planning would be orphaned", async () => {
    const { applyContractAmendment, previewAmendmentAmounts } = await import("../src/services/studio/contractAmendment");
    const make = async (name: string) => {
      const draft = await createPendingContract(actor, {
        idempotencyKey: randomUUID(), projectTypeId: typeId, customerName: name,
        mobile: `0918${Date.now().toString().slice(-7)}`, programDate: tomorrow(),
        items: [{ title: "خدمت محافظتی", quantity: 1, unitPrice: 1_000_000 }], paidAmount: 0,
      });
      return approveContract(actor, draft.id);
    };
    const proposal = (revision: string) => ({
      expectedRevision: revision, reason: "آزمون حفاظت وابستگی", requestKey: `guard-${randomUUID()}`,
      items: [{ title: "خدمت جدید", quantity: "1.00", unitPrice: "1000000.00" }],
      discountAmount: "0.00", expectedDeposit: "0.00",
      paymentPlan: { expectedDeposit: "0.00", dueDates: ["2030-03-01T10:00:00.000Z"] },
    });

    const installmentContract = await make("حفاظت قسط ساختگی");
    const [installmentRow] = await db.insert(studioInstallments).values({
      contractId: installmentContract.id, title: "قسط ثبت‌شده", amount: "1000000.00",
      dueDate: new Date("2030-02-01T10:00:00.000Z"), position: 0,
    }).returning();
    const [projectPayment] = await db.insert(studioProjectPayments).values({
      studioProjectId: installmentContract.project.id, amount: "1000000.00",
      paymentType: "installment_1", paymentMethod: "card_transfer", financialStatus: "posted", status: "received",
    }).returning();
    await db.insert(studioInstallmentAllocations).values({
      installmentId: installmentRow.id, studioPaymentId: projectPayment.id, amount: "1000000.00",
    });
    const [installmentCurrent] = await db.select().from(studioContracts).where(eq(studioContracts.id, installmentContract.id));
    await expect(previewAmendmentAmounts(actor, installmentContract.id, proposal(installmentCurrent.updatedAt.toISOString())))
      .resolves.toMatchObject({ installmentChanges: { blocker: expect.stringContaining("تخصیص پرداخت"),
        previous: [{ amount: "1000000.00", dueDate: "2030-02-01T10:00:00.000Z" }],
        proposed: [{ amount: "1000000.00", dueDate: "2030-03-01T10:00:00.000Z" }],
      } });
    await expect(applyContractAmendment(actor, installmentContract.id, proposal(installmentCurrent.updatedAt.toISOString()))).rejects.toThrow("تخصیص پرداخت");
    expect((await db.select().from(studioInstallments).where(eq(studioInstallments.id, installmentRow.id))).length).toBe(1);
    const { paymentPlan: _newPlan, ...withoutNewDates } = proposal(installmentCurrent.updatedAt.toISOString());
    const preservePlan = { ...withoutNewDates, useExistingInstallmentDates: true };
    const previousInstallments = await db.select().from(studioInstallments).where(eq(studioInstallments.contractId, installmentContract.id));
    const previousAllocations = await db.select().from(studioInstallmentAllocations).where(eq(studioInstallmentAllocations.installmentId, installmentRow.id));
    const preview = await previewAmendmentAmounts(actor, installmentContract.id, preservePlan);
    expect(preview.installmentChanges).toMatchObject({ preserved: true, blocker: null, proposed: preview.installmentChanges.previous });
    await expect(applyContractAmendment(actor, installmentContract.id, {
      ...preservePlan, confirmationSnapshot: preview.confirmationSnapshot,
    })).resolves.toMatchObject({ idempotent: false });
    expect(await db.select().from(studioInstallments).where(eq(studioInstallments.contractId, installmentContract.id))).toEqual(previousInstallments);
    expect(await db.select().from(studioInstallmentAllocations).where(eq(studioInstallmentAllocations.installmentId, installmentRow.id))).toEqual(previousAllocations);


    const planningContract = await make("حفاظت برنامه‌ریزی ساختگی");
    const [item] = await db.select().from(studioContractItems).where(eq(studioContractItems.contractId, planningContract.id)).limit(1);
    const person = await createStudioPersonnel({ fullName: "پرسنل حفاظت", mobile: `0939${Date.now().toString().slice(-7)}`, personnelType: "temporary_worker", primaryRole: "photographer", status: "active" });
    const [planning] = await db.insert(studioPlanningPersonnel).values({
      contractItemId: item.id, personnelId: person.id, startsAt: new Date(), endsAt: new Date(Date.now() + 3600000),
      wageSnapshot: "0.00", assignedById: actor.employeeId,
    }).returning();
    const [planningCurrent] = await db.select().from(studioContracts).where(eq(studioContracts.id, planningContract.id));
    await expect(applyContractAmendment(actor, planningContract.id, proposal(planningCurrent.updatedAt.toISOString()))).rejects.toThrow("تخصیص برنامه‌ریزی");
    expect((await db.select().from(studioPlanningPersonnel).where(eq(studioPlanningPersonnel.id, planning.id))).length).toBe(1);

    const equipmentContract = await make("حفاظت تجهیز ساختگی");
    const [equipmentItem] = await db.select().from(studioContractItems).where(eq(studioContractItems.contractId, equipmentContract.id)).limit(1);
    const equipment = await createStudioEquipment({ title: "تجهیز آزمون اصلاحیه", category: "camera", serialNumber: randomUUID(), currentHealthStatus: "healthy", locationType: "in_studio" });
    const from = tomorrow(), to = new Date(+from + 3600000);
    const [reserve] = await db.insert(equipmentReservations).values({
      equipmentId: equipment.id, studioProjectId: equipmentContract.project.id, contractItemId: equipmentItem.id,
      reservedFrom: from, reservedTo: to,
    }).returning();
    const [equipmentCurrent] = await db.select().from(studioContracts).where(eq(studioContracts.id, equipmentContract.id));
    await expect(applyContractAmendment(actor, equipmentContract.id, proposal(equipmentCurrent.updatedAt.toISOString()))).rejects.toThrow("وابستگی تجهیز یا اجاره");
    expect(await db.select().from(equipmentReservations).where(eq(equipmentReservations.id, reserve.id))).toHaveLength(1);
    await db.delete(equipmentReservations).where(eq(equipmentReservations.id, reserve.id));
    const [rental] = await db.insert(rentalEquipment).values({
      studioProjectId: equipmentContract.project.id, contractItemId: equipmentItem.id,
      itemTitle: "اجارهٔ ساختگی", rentalCompany: "شرکت ساختگی", pickupDate: from, returnDate: to,
    }).returning();
    await expect(applyContractAmendment(actor, equipmentContract.id, proposal(equipmentCurrent.updatedAt.toISOString()))).rejects.toThrow("وابستگی تجهیز یا اجاره");
    expect(await db.select().from(rentalEquipment).where(eq(rentalEquipment.id, rental.id))).toHaveLength(1);

    const retained = {
      ...proposal(equipmentCurrent.updatedAt.toISOString()),
      items: [{ itemId: equipmentItem.id, quantity: equipmentItem.quantity, unitPrice: "1100000.00" }],
    };
    await expect(applyContractAmendment(actor, equipmentContract.id, {
      ...retained, items: [{ ...retained.items[0], itemId: item.id }],
    })).rejects.toMatchObject({ status: 422 });
    const linkedQuantity = { ...retained, items: [{ ...retained.items[0], quantity: "2.00" }] };
    await expect(previewAmendmentAmounts(actor, equipmentContract.id, linkedQuantity)).rejects.toMatchObject({ status: 409 });
    await expect(applyContractAmendment(actor, equipmentContract.id, linkedQuantity)).rejects.toMatchObject({ status: 409 });
    await expect(previewAmendmentAmounts(actor, equipmentContract.id, proposal(equipmentCurrent.updatedAt.toISOString())))
      .resolves.toMatchObject({ itemChanges: {
        proposed: [{ itemId: null, title: "خدمت جدید" }],
        removed: [{ itemId: equipmentItem.id, dependencies: ["rental"] }],
        removalBlocked: true,
      } });
    await expect(previewAmendmentAmounts(actor, equipmentContract.id, retained)).resolves.toMatchObject({
      itemChanges: { proposed: [{ itemId: equipmentItem.id, unitPrice: "1100000.00", dependencies: ["rental"] }],
        removed: [], removalBlocked: false },
    });
    await expect(previewAmendmentAmounts(actor, equipmentContract.id, {
      ...retained, items: [{ ...retained.items[0], itemId: item.id }],
    })).rejects.toMatchObject({ status: 422 });
    expect(await db.select().from(studioContractItems).where(eq(studioContractItems.id, equipmentItem.id))).toMatchObject([
      { unitPrice: equipmentItem.unitPrice },
    ]);
    await expect(applyContractAmendment(actor, equipmentContract.id, retained)).resolves.toMatchObject({
      idempotent: false, total: "1100000.00",
    });
    expect(await db.select().from(studioContractItems).where(eq(studioContractItems.id, equipmentItem.id))).toMatchObject([
      { title: equipmentItem.title, quantity: equipmentItem.quantity, unitPrice: "1100000.00" },
    ]);
    expect(await db.select().from(rentalEquipment).where(eq(rentalEquipment.id, rental.id))).toMatchObject([
      { contractItemId: equipmentItem.id },
    ]);
  });

  it("synchronizes approved scheduling edits without moving a delivery or allocated personnel", async () => {
    const start = new Date("2035-09-10T09:00:00.000Z");
    const end = new Date("2035-09-10T14:00:00.000Z");
    const draft = await createPendingContract(actor, {
      idempotencyKey: randomUUID(), projectTypeId: typeId, customerName: "زمان‌بندی ساختگی",
      mobile: "09000000872", programDate: start, programEndDate: end, executionLocation: "محل اول",
      items: [{ title: "خدمت برنامه‌ریزی", unitPrice: 1_000_000 }],
    });
    const approved = await approveContract(actor, draft.id);
    const [delivery] = await db.insert(studioCalendarEvents).values({
      studioProjectId: approved.studioProjectId, title: "تحویل ساختگی",
      startTime: end, endTime: new Date(+end + 3_600_000), eventType: "delivery", location: "دفتر",
    }).returning();
    const moved = new Date("2035-09-12T10:00:00.000Z");
    const movedEnd = new Date(+moved + 5 * 3_600_000);
    const edit = await updateContract(actor, draft.id, { programDate: moved });
    expect(edit).toMatchObject({ programDate: moved, programEndDate: movedEnd });
    const extended = new Date(+movedEnd + 3_600_000);
    await updateContract(actor, draft.id, { programEndDate: extended });
    await updateContract(actor, draft.id, { executionLocation: "محل جدید", notes: "یادداشت ساختگی تازه" });
    const shootingScope = and(eq(studioCalendarEvents.contractId, draft.id), eq(studioCalendarEvents.eventType, "shooting"));
    const [shooting] = await db.select().from(studioCalendarEvents).where(shootingScope);
    expect(shooting).toMatchObject({ startTime: moved, endTime: extended, location: "محل جدید", notes: "یادداشت ساختگی تازه" });
    expect(await db.select().from(studioProjects).where(eq(studioProjects.id, approved.studioProjectId)))
      .toMatchObject([{ eventDate: moved, mainLocation: "محل جدید" }]);
    expect(await db.select().from(studioCalendarEvents).where(eq(studioCalendarEvents.id, delivery.id))).toEqual([delivery]);
    await expect(updateContract(actor, draft.id, { programEndDate: start })).rejects.toMatchObject({ status: 422 });
    const assigned = await createStudioPersonnel({ fullName: "پرسنل زمان‌بندی", mobile: "09000000873", personnelType: "temporary_worker", primaryRole: "photographer", status: "active" });
    await db.insert(studioPlanningPersonnel).values({
      contractItemId: approved.items[0].id, personnelId: assigned.id, startsAt: moved, endsAt: extended, assignedById: actor.employeeId,
    });
    await expect(updateContract(actor, draft.id, { programDate: start })).rejects.toMatchObject({ status: 409 });
    expect(await db.select().from(studioCalendarEvents).where(shootingScope)).toEqual([shooting]);
    expect((await db.select().from(studioContracts).where(eq(studioContracts.id, draft.id)))[0].programDate).toEqual(moved);
  });

  it("plans every contract item with wage snapshots and conflict protection", async () => {
    const person = await createStudioPersonnel({ fullName: "عکاس تست نهایی", mobile: `0935${Date.now().toString().slice(-7)}`, personnelType: "temporary_worker", primaryRole: "photographer", status: "active", skills: [{ skillTitle: "عکاسی", skillCategory: "shooting" }] });
    const equipment = await createStudioEquipment({ title: "دوربین تست نهایی", category: "camera", serialNumber: randomUUID(), currentHealthStatus: "healthy", locationType: "in_studio" });
    const [photo, video] = contract.items;
    const startsAt = contract.programDate, endsAt = contract.programEndDate;
    const assignment = await assignPersonnelToItem(actor, photo.id, { personnelId: person.id, startsAt, endsAt, wageAmount: 5_000_000 });
    expect(Number(assignment.wageSnapshot)).toBe(5_000_000);
    const [stored] = await db.select().from(studioPlanningPersonnel).where(eq(studioPlanningPersonnel.id, assignment.id));
    expect(Number(stored.wageSnapshot)).toBe(5_000_000);
    const [wageSource] = await db.select().from(atelierExpenseSources).where(and(eq(atelierExpenseSources.sourceType, "personnel_wage"), eq(atelierExpenseSources.sourceId, stored.salaryRecordId!)));
    const [wageExpense] = await db.select().from(expenses).where(eq(expenses.id, wageSource.expenseId));
    expect(wageExpense).toMatchObject({ paymentStatus: "unpaid", paidAmount: "0.00" });
    expect(Number(wageExpense.amount)).toBe(5_000_000);
    await expect(assignPersonnelToItem(actor, video.id, { personnelId: person.id, startsAt, endsAt, wageAmount: 7_000_000 })).resolves.toBeTruthy();
    const other = await createPendingContract(actor, { idempotencyKey: randomUUID(), projectTypeId: typeId, customerName: "تداخل قرارداد دیگر", mobile: `0918${Date.now().toString().slice(-7)}`, programDate: startsAt, programEndDate: endsAt, items: [{ title: "کار همزمان", quantity: 1, unitPrice: 1_000_000 }] });
    const approvedOther = await approveContract(actor, other.id);
    await expect(assignPersonnelToItem(actor, approvedOther.items[0].id, { personnelId: person.id, startsAt, endsAt, wageAmount: 1_000_000 })).rejects.toThrow("برنامه دیگری");
    const equipmentAssignment = await assignEquipmentToItem(actor, photo.id, { equipmentId: equipment.id, startsAt, endsAt });
    await expect(assignEquipmentToItem(actor, video.id, { equipmentId: equipment.id, startsAt, endsAt })).rejects.toThrow("تداخل زمانی");
    expect(await db.select().from(equipmentReservations).where(eq(equipmentReservations.contractItemId, photo.id))).toHaveLength(1);
    const shorterEnd = new Date(+new Date(endsAt) - 30 * 60_000);
    const editedPerson = await updatePersonnelAssignment(actor, photo.id, assignment.id, { personnelId: person.id, startsAt, endsAt: shorterEnd, wageAmount: 5_500_000 });
    expect(Number(editedPerson.wageSnapshot)).toBe(5_500_000);
    const editedEquipment = await updateEquipmentAssignment(actor, photo.id, equipmentAssignment.id, { equipmentId: equipment.id, startsAt, endsAt: shorterEnd });
    expect(+new Date(editedEquipment.reservedTo)).toBe(+shorterEnd);
    await deleteEquipmentAssignment(actor, photo.id, equipmentAssignment.id);
    await deletePersonnelAssignment(actor, photo.id, assignment.id);
    expect(await db.select().from(studioPlanningPersonnel).where(eq(studioPlanningPersonnel.id, assignment.id))).toHaveLength(0);
    expect(await db.select().from(equipmentReservations).where(eq(equipmentReservations.id, equipmentAssignment.id))).toHaveLength(0);
    expect((await getPlanning(null)).contracts.some((row) => row.id === contract.id)).toBe(true);
  });

  it("edits contract finance, preserves installment allocations, and records auditable balance adjustments", async () => {
    await expect(updateContractFinance(actor, contract.id, { discountAmount: 75_000_000 })).rejects.toThrow("دریافت‌شده");
    const finance = await updateContractFinance(actor, contract.id, { discountAmount: 15_000_000, financialNotes: "اصلاح توافق نهایی" });
    expect(finance).toMatchObject({ finalAmount: 85_000_000, paidAmount: 30_000_000, balanceDue: 55_000_000 });
    const dueSoon = new Date(Date.now() + 2 * 86400000), later = new Date(Date.now() + 20 * 86400000);
    const installments = await saveContractInstallments(actor, contract.id, [{ title: "روز مراسم", amount: 25_000_000, dueDate: dueSoon }, { title: "تحویل فایل", amount: 30_000_000, dueDate: later }]);
    const paymentKey = randomUUID();
    const payment = await payAtelierInstallment(actor, installments[0].id, { amount: 5_000_000, accountId, paidAt: new Date(), paymentMethod: "card_transfer", idempotencyKey: paymentKey });
    const replay = await payAtelierInstallment(actor, installments[0].id, { amount: 5_000_000, accountId, paidAt: new Date(), paymentMethod: "card_transfer", idempotencyKey: paymentKey });
    expect(replay.id).toBe(payment.id);
    expect((await db.select().from(studioInstallmentAllocations).where(eq(studioInstallmentAllocations.installmentId, installments[0].id))).reduce((sum, row) => sum + Number(row.amount), 0)).toBe(5_000_000);
    await expect(payAtelierInstallment(actor, installments[0].id, { amount: 20_000_001, accountId, idempotencyKey: randomUUID() })).rejects.toThrow("مانده قسط");
    const changedDue = new Date(Date.now() + 3 * 86400000);
    await saveContractInstallments(actor, contract.id, [{ id: installments[0].id, title: "روز مراسم", amount: 25_000_000, dueDate: changedDue }, { id: installments[1].id, title: "تحویل فایل", amount: 30_000_000, dueDate: later }]);
    expect(Math.floor(+new Date((await db.select().from(studioInstallments).where(eq(studioInstallments.id, installments[0].id)))[0].dueDate) / 1000)).toBe(Math.floor(+changedDue / 1000));
    const retained = { id: installments[0].id, title: "روز مراسم", amount: 25_000_000, dueDate: changedDue };
    const unpaid = { id: installments[1].id, title: "تحویل فایل", amount: 30_000_000, dueDate: later };
    await expect(saveContractInstallments(actor, contract.id, [unpaid, retained])).resolves.toMatchObject([
      { id: unpaid.id, position: 0 }, { id: retained.id, position: 1 },
    ]);
    await expect(saveContractInstallments(actor, contract.id, [{ title: "قسط جایگزین", amount: 30_000_000, dueDate: later }]))
      .rejects.toMatchObject({ status: 409 });
    const replaced = await saveContractInstallments(actor, contract.id, [
      { title: "قسط جایگزین", amount: 30_000_000, dueDate: later }, retained,
    ]);
    expect(replaced).toMatchObject([{ title: "قسط جایگزین", position: 0 }, { id: retained.id, position: 1 }]);
    expect(replaced[0].id).not.toBe(unpaid.id);
    expect(await db.select().from(studioInstallmentAllocations).where(eq(studioInstallmentAllocations.installmentId, retained.id)))
      .toMatchObject([{ amount: "5000000.00" }]);

    const before = Number((await db.select().from(accounts).where(eq(accounts.id, accountId)))[0].balance), target = before + 1_234_567;
    const adjustment = await adjustAtelierAccountBalance(actor, accountId, { newBalance: target, reason: "اصلاح مغایرت موجودی بانک", idempotencyKey: randomUUID() });
    expect(Number(adjustment.delta)).toBe(1_234_567);
    expect(Number((await db.select().from(accounts).where(eq(accounts.id, accountId)))[0].balance)).toBe(target);
    expect(await db.select().from(accountBalanceAdjustments).where(eq(accountBalanceAdjustments.id, adjustment.id))).toHaveLength(1);
    expect((await db.select().from(auditLogs).where(eq(auditLogs.entityId, accountId))).some((row) => row.action === "ATELIER_ACCOUNT_BALANCE_ADJUSTED")).toBe(true);
    const center = await getAtelierFinanceCenter(null);
    expect(center.installments.find((row) => row.id === installments[0].id)).toMatchObject({ paidAmount: 5_000_000, remainingAmount: 20_000_000 });
    expect((await getFinalNotifications(null, false, actor)).some((row) => row.conditionKey === `installment-due:${installments[0].id}`)).toBe(true);
  });

  it("creates and resolves the critical rented-equipment reminder without deleting history", async () => {
    const drone = contract.items.find((item: any) => item.title === "پهپاد");
    const rental = await addRentalRequirement(actor, drone.id, { itemTitle: "پهپاد حرفه‌ای", supplierName: "اجاره‌دهنده تست", neededAt: contract.programDate, returnAt: contract.programEndDate, estimatedCost: 4_000_000 });
    const [rentalSource] = await db.select().from(atelierExpenseSources).where(and(eq(atelierExpenseSources.sourceType, "rental"), eq(atelierExpenseSources.sourceId, rental.id)));
    expect(Number((await db.select().from(expenses).where(eq(expenses.id, rentalSource.expenseId)))[0].amount)).toBe(4_000_000);
    const before = await getFinalNotifications(null, false, actor);
    const reminder = before.find((item) => item.conditionKey === `rental:${rental.id}`) as any;
    expect(reminder?.priority).toBe("critical");
    expect(String(reminder?.message)).toContain("پهپاد حرفه‌ای");
    await setNotificationArchived(actor, reminder!.id, true);
    expect((await getFinalNotifications(null, false, actor)).some((item) => item.id === reminder!.id)).toBe(false);
    expect((await getFinalNotifications(null, true, actor)).some((item) => item.id === reminder!.id)).toBe(true);
    await setNotificationArchived(actor, reminder!.id, false);
    expect((await getFinalNotifications(null, false, actor)).some((item) => item.id === reminder!.id)).toBe(true);
    await markRentalAsRented(actor, rental.id, 3_500_000);
    const after = await getFinalNotifications(null, false, actor);
    expect(after.some((item) => item.conditionKey === `rental:${rental.id}`)).toBe(false);
    const [stored] = await db.select().from(rentalEquipment).where(eq(rentalEquipment.id, rental.id));
    expect(stored).toMatchObject({ status: "rented", markedRentedById: actorId });
    expect(Number((await db.select().from(expenses).where(eq(expenses.id, rentalSource.expenseId)))[0].amount)).toBe(3_500_000);
  });

  it("keeps daily visits and reservations lightweight, consistent, and outside formal customers", async () => {
    const visitMobile = `0921${Date.now().toString().slice(-7)}`;
    const reservationMobile = `0990${Date.now().toString().slice(-7)}`;
    const visit = await saveDailyVisit(actor, { title: "عکس پرسنلی", date: new Date(), price: 2_000_000, paidAmount: 500_000, customerName: "مراجعه تست", mobile: visitMobile, accountId });
    expect(visit.remainingAmount).toBe(1_500_000);
    expect((await listDailyVisits()).some((row) => row.id === visit.id)).toBe(true);
    const visitDay = toBusinessGregorianDateString(visit.visitDate);
    const selectedDay = parseDashboardRange(visitDay, visitDay);
    expect((await listDailyVisits({ from: selectedDay.start, to: selectedDay.end })).some(row => row.id === visit.id)).toBe(true);
    const oldDay = parseDashboardRange("2020-01-01", "2020-01-01");
    expect((await listDailyVisits({ from: oldDay.start, to: oldDay.end })).some(row => row.id === visit.id)).toBe(false);
    const balanceBefore = Number((await db.select().from(accounts).where(eq(accounts.id, accountId)))[0].balance);
    const secondKey = randomUUID(), secondDate = new Date();
    const second = await recordAtelierReceipt(actor, { sourceType: "daily_visit", sourceId: visit.id, accountId, amount: 750_000, paidAt: secondDate, idempotencyKey: secondKey });
    const replay = await recordAtelierReceipt(actor, { sourceType: "daily_visit", sourceId: visit.id, accountId, amount: 750_000, paidAt: secondDate, idempotencyKey: secondKey });
    expect(replay.id).toBe(second.id);
    await recordAtelierReceipt(actor, { sourceType: "daily_visit", sourceId: visit.id, accountId, amount: 750_000, idempotencyKey: randomUUID() });
    const paidVisit = (await listDailyVisits()).find((row) => row.id === visit.id)!;
    expect(paidVisit).toMatchObject({ paidAmount: 2_000_000, remainingAmount: 0 });
    expect(paidVisit.paymentHistory).toHaveLength(3);
    expect(Number((await db.select().from(accounts).where(eq(accounts.id, accountId)))[0].balance) - balanceBefore).toBe(1_500_000);
    await expect(recordAtelierReceipt(actor, { sourceType: "daily_visit", sourceId: visit.id, accountId, amount: 1, idempotencyKey: randomUUID() })).rejects.toThrow();
    const reservation = await saveReservation(actor, { title: "رزرو پرتره", date: tomorrow(), customerName: "رزرو تست", mobile: reservationMobile });
    expect(reservation.remainingAmount).toBe(0);
    expect(reservation.invoiceId).toBeNull();
    await completeReservation(actor, reservation.id);
    expect((await listReservations(undefined, actor)).find((row) => row.id === reservation.id)).toBeUndefined();
    expect(await db.select().from(studioReservations).where(eq(studioReservations.id, reservation.id))).toHaveLength(0);
    const convertible = await saveReservation(actor, { title: "رزرو قابل انتقال", date: tomorrow(), customerName: "انتقال تست", mobile: `0991${Date.now().toString().slice(-7)}` });
    await expect(convertReservationToDailyVisit(actor, convertible.id, { price: 100_000, paidAmount: 100_001, accountId })).rejects.toThrow();
    expect(await db.select().from(studioReservations).where(eq(studioReservations.id, convertible.id))).toHaveLength(1);
    const converted = await convertReservationToDailyVisit(actor, convertible.id, { price: 100_000, paidAmount: 0 });
    expect(converted.title).toBe("رزرو قابل انتقال");
    const firstPage = await listDailyVisits({ limit: 1, offset: 0 });
    const secondPage = await listDailyVisits({ limit: 1, offset: 1 });
    expect(firstPage).toHaveLength(1);
    expect(secondPage).toHaveLength(1);
    expect(firstPage[0].id).not.toBe(secondPage[0].id);
    expect(await db.select().from(studioReservations).where(eq(studioReservations.id, convertible.id)))
      .toMatchObject([{ status: "converted", convertedVisitId: converted.id, completedById: actorId }]);
    expect((await listReservations(undefined, actor)).some(row => row.id === convertible.id)).toBe(false);
    expect(await listReservations(undefined, actor, { status: "converted" })).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: convertible.id, convertedVisitId: converted.id })]),
    );
    await expect(completeReservation(actor, convertible.id)).rejects.toMatchObject({ status: 404 });
    expect((await convertReservationToDailyVisit(actor, convertible.id, { price: 100_000, paidAmount: 0 })).id).toBe(converted.id);
    const simpleCustomers = await db.select().from(customers).where(sql`${customers.mobile} IN (${visitMobile},${reservationMobile})`);
    expect(simpleCustomers).toHaveLength(1);
    expect(await db.select().from(studioCustomers).where(inArray(studioCustomers.customerId, simpleCustomers.map((row) => row.id)))).toHaveLength(0);
  });

  it("converts one reservation exactly once under concurrent requests", async () => {
    const reservation = await saveReservation(actor, {
      title: "رزرو هم‌زمانی",
      date: new Date("2047-05-01T10:00:00Z"),
      durationMinutes: 45,
      customerName: "هم‌زمانی تست",
      mobile: `0988${Date.now().toString().slice(-7)}`,
    });
    const equipment = await createStudioEquipment({ title: "تجهیز تبدیل رزرو", category: "camera", serialNumber: randomUUID(), currentHealthStatus: "healthy", locationType: "in_studio" });
    const [allocation] = await db.insert(equipmentReservations).values({
      equipmentId: equipment.id, studioReservationId: reservation.id,
      reservedFrom: reservation.reservedAt, reservedTo: reservation.reservedUntil!,
    }).returning();
    const [first, second] = await Promise.all([
      convertReservationToDailyVisit(actor, reservation.id, { price: 250_000, paidAmount: 0 }),
      convertReservationToDailyVisit(actor, reservation.id, { price: 250_000, paidAmount: 0 }),
    ]);
    expect(first.id).toBe(second.id);
    expect(await db.select().from(studioReservations).where(eq(studioReservations.id, reservation.id)))
      .toMatchObject([{ status: "converted", convertedVisitId: first.id }]);
    const replacement = await saveReservation(actor, {
      title: "رزرو مجدد همین بازه",
      date: reservation.reservedAt,
      strictTimeSlot: true,
      durationMinutes: 45,
      customerName: reservation.customerName,
      mobile: reservation.mobile,
    });
    expect(replacement.id).not.toBe(reservation.id);
    expect(await db.select().from(equipmentReservations).where(eq(equipmentReservations.id, allocation.id)))
      .toMatchObject([{ status: "cancelled", studioReservationId: reservation.id }]);
    const { reservationConversionIssues } = await import("../src/services/studio/reconciliation");
    expect((await reservationConversionIssues(actor)).some(row => row.reservation_id === reservation.id)).toBe(false);
    expect(await db.select().from(studioDailyVisits).where(eq(studioDailyVisits.id, first.id))).toHaveLength(1);
    expect((await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, reservation.id), eq(auditLogs.action, "RESERVATION_CONVERTED_TO_DAILY_VISIT")))).length).toBe(1);
  });

  it("requires ownership, active delegation and delete permission even for a visible reservation", async () => {
    const role = (...permissions: string[]) => ({ ...actor, permissions: new Set(["studio.daily_visits.manage", "studio.reservations.edit", ...permissions]) });
    const limited = { ...role("studio.reservations.delete"), roleCode: "staff" };
    const noManage = { ...limited, permissions: new Set(["studio.reservations.edit", "studio.reservations.delete"]) };
    const reservation = await saveReservation(actor, { title: "آزمون مجوز تبدیل", date: tomorrow(), customerName: "آزمون محدود", mobile: "0997" + Date.now().toString().slice(-7) });
    const input = { price: 250000, paidAmount: 0 };
    const convert = (user: EmployeeContext) => convertReservationToDailyVisit(user, reservation.id, input);
    await expect(convert(limited)).rejects.toMatchObject({ status: 403 });
    const [person] = await db.insert(studioPersonnel).values({ fullName: "مسئول آزمایشی", employeeId: actorId, mobile: "0996" + Date.now().toString().slice(-7), primaryRole: "photographer" }).returning();
    await db.execute(sql`INSERT INTO reservation_managers(reservation_id,personnel_id) VALUES(${reservation.id},${person.id})`);
    await expect(convert(noManage)).rejects.toMatchObject({ status: 403 });
    await expect(convert(role())).rejects.toMatchObject({ status: 403 });
    await db.update(studioReservations).set({ ownerEmployeeId: null }).where(eq(studioReservations.id, reservation.id));
    await expect(convert(limited)).rejects.toMatchObject({ status: 403 });
    await db.update(studioReservations).set({ ownerEmployeeId: actorId }).where(eq(studioReservations.id, reservation.id));
    const key = "reservation-conversion:" + reservation.id;
    await expect(saveDailyVisit(limited, { ...input, idempotencyKey: key })).rejects.toMatchObject({ status: 400 });
    expect(await db.select().from(studioDailyVisits).where(eq(studioDailyVisits.idempotencyKey, key))).toHaveLength(0);
    const visit = await convert(limited);
    expect((await convert(limited)).id).toBe(visit.id);
    await expect(convert(noManage)).rejects.toMatchObject({ status: 403 });
    await expect(convert(role())).rejects.toMatchObject({ status: 403 });
    await expect(convert({ ...limited, employeeId: randomUUID() })).rejects.toMatchObject({ status: 404 });
  });

  it("includes signed, running and completed contracts in approved phone selection", async () => {
    const { filters, collectPhones } = await import("../src/services/studio/phoneExport");
    const selection = filters({ category: "signed", ids: [contract.customer.id] });
    const setStatus = (status: string) => db.update(studioContracts).set({ status }).where(eq(studioContracts.id, contract.id));
    try {
      for (const status of ["signed", "in_progress", "completed", "draft", "cancelled"]) {
        await setStatus(status);
        const result = await collectPhones(selection, new AbortController().signal);
        const approved = !["draft", "cancelled"].includes(status);
        expect(result.counts.exported, status).toBe(approved ? 1 : 0);
        expect(await new Response(result.stream()).text(), status).toBe(approved ? contract.customer.mobile : "");
      }
    } finally {
      await setStatus("signed");
    }
  });

  it("preserves an authorized reservation and a preexisting unlinked visit for reconciliation", async () => {
    const employeeId = randomUUID();
    const mobile = "0998" + String(Date.now()).slice(-7);
    const limited: EmployeeContext = {
      employeeId, employeeName: "آزمایش تطبیق رزرو", roleCode: "staff",
      permissions: new Set(["studio.daily_visits.manage", "studio.reservations.edit", "studio.reservations.delete"]),
    };
    await db.insert(employees).values({ id: employeeId, code: randomUUID(), name: limited.employeeName, mobile });
    const [person] = await db.insert(studioPersonnel).values({ fullName: limited.employeeName, employeeId, mobile, primaryRole: "photographer" }).returning();
    const reservation = await saveReservation(limited, {
      title: "رزرو مغایر ساختگی", date: tomorrow(), customerName: "مراجعهٔ قدیمی", mobile,
    });
    await db.execute(sql`INSERT INTO reservation_managers(reservation_id,personnel_id) VALUES(${reservation.id},${person.id})`);
    const key = "reservation-conversion:" + reservation.id;
    const [historical] = await db.insert(studioDailyVisits).values({
      title: reservation.title, visitDate: reservation.reservedAt, customerName: reservation.customerName,
      mobile, idempotencyKey: key, createdById: employeeId,
    }).returning();
    await expect(convertReservationToDailyVisit(limited, reservation.id, { price: 250000, paidAmount: 0 }))
      .rejects.toMatchObject({ status: 409, code: "RESERVATION_CONVERSION_REQUIRES_RECONCILIATION" });
    expect(await db.select().from(studioReservations).where(eq(studioReservations.id, reservation.id))).toHaveLength(1);
    expect(await db.select().from(studioDailyVisits).where(eq(studioDailyVisits.idempotencyKey, key))).toEqual([historical]);
    expect(await db.select().from(invoices).where(eq(invoices.requestKey, "atelier-daily_visit:" + key))).toHaveLength(0);
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, reservation.id), eq(auditLogs.action, "RESERVATION_CONVERTED_TO_DAILY_VISIT")))).toHaveLength(0);
  });

  it("combines approved status, service, package, contact and manual selection on the same contract", async () => {
    const { filters, collectPhones } = await import("../src/services/studio/phoneExport");
    const pack = "پکیج آزمون " + randomUUID();
    const criteria = { ids: [contract.customer.id], category: "signed", phone: contract.customer.mobile, service: "عکاسی", pack };
    const read = async (patch: Record<string, unknown>) => {
      const result = await collectPhones(filters({ ...criteria, ...patch }), new AbortController().signal);
      return new Response(result.stream()).text();
    };
    const snapshot = await db.execute<{ saved: string | null }>(sql`select package_snapshot::text as saved from studio_contracts where id=${contract.id}`);
    try {
      await db.execute(sql`update studio_contracts set package_snapshot=${JSON.stringify({ name: pack })}::jsonb where id=${contract.id}`);
      expect(await read({})).toBe(contract.customer.mobile);
      for (const miss of [{ pack: randomUUID() }, { service: randomUUID() }, { ids: [randomUUID()] }, { category: "draft" }]) {
        expect(await read(miss)).toBe("");
      }
    } finally {
      await db.execute(sql`update studio_contracts set package_snapshot=${snapshot.rows[0].saved}::jsonb where id=${contract.id}`);
    }
  });

  it("keeps a linked reservation on its confirmed customer and rolls back a different debtor", async () => {
    const suffix = Date.now().toString().slice(-7);
    const person = { name: "آزمون پیوند رزرو", mobile: "0937" + suffix, phone: "02133334444" };
    const client = await createQuickStudioCustomer(person);
    const reservation = await saveReservation(actor, {
      title: "حفظ ارتباط پرونده", date: tomorrow(), customerName: person.name, mobile: person.mobile,
      customerRevision: { studioId: client.id },
    });
    expect(reservation.customerId).toBe(client.customerId);
    const input = { price: 90000, paidAmount: 0 };
    const key = "reservation-conversion:" + reservation.id;
    await expect(convertReservationToDailyVisit(actor, reservation.id, { ...input, mobile: "0938" + suffix }))
      .rejects.toThrow("شماره تماس با مشتری متصل");
    expect(await db.select().from(studioReservations).where(eq(studioReservations.id, reservation.id)))
      .toMatchObject([{ status: "pending", convertedVisitId: null }]);
    expect(await db.select().from(studioDailyVisits).where(eq(studioDailyVisits.idempotencyKey, key))).toHaveLength(0);
    expect(await db.select().from(invoices).where(eq(invoices.requestKey, "atelier-daily_visit:" + key))).toHaveLength(0);
    const visit = await convertReservationToDailyVisit(actor, reservation.id, input);
    expect(visit.customerId).toBe(client.customerId);
    expect((await db.select({ phone: customers.phone }).from(customers)
      .where(eq(customers.id, client.customerId)))[0].phone).toBe(person.phone);
    expect((await convertReservationToDailyVisit(actor, reservation.id, input)).id).toBe(visit.id);
  });

  it("uses exact primary identity before pagination even when secondary numbers overlap", async () => {
    const mobile = "0918" + Date.now().toString().slice(-7);
    const input = { name: "پرونده سریع ساختگی", mobile, phone: "۰۲۱-۲۲۲۲۳۳۳۳" };
    const created = await createQuickStudioCustomer(input);
    await expect(createQuickStudioCustomer(input)).rejects.toThrow();
    await createQuickStudioCustomer({ ...input, mobile: "0919" + mobile.slice(4), phone: mobile });
    const filter = { search: mobile, exactMobile: mobile, pageSize: 1 };
    const result = await listStudioCustomers(filter);
    expect(result.customers).toMatchObject([{ id: created.id, phone: "02122223333" }]);
    expect((await listStudioCustomers({ ...filter, allowedCoreProjectIds: [] })).customers).toEqual([]);
  });

  it("normalizes secondary contacts and preserves them while hidden or omitted", async () => {
    const config = await getAtelierConfig();
    const id = contract.customer.studioCustomerId;
    const current = async () => (await db.select({ phone: customers.phone }).from(customers)
      .where(eq(customers.id, contract.customer.id)))[0].phone;
    const previous = await current();
    const configure = (visible: boolean, required: boolean) => saveAtelierConfig(actor, {
      ...config, contract: { ...(config.contract as object), customerFields: contractCustomerFields(config)
        .map(field => field.key === "phone" ? { ...field, visible, required } : field) },
    });
    const row = async () => (await listContractCustomers(null, false, [], [], "directory")).find(client => client.id === id);
    try {
      await updateStudioCustomer(id, { profileChanges: { phone: "۰۲۱-۲۲۲۲۳۳۳۳" } });
      expect(await row()).toMatchObject({ phone: "02122223333" });
      await expect(updateStudioCustomer(id, { phone: "bad" })).rejects.toThrow();
      await configure(true, true);
      await expect(updateStudioCustomer(id, { profileChanges: { phone: " " } })).rejects.toThrow();
      await configure(false, false);
      await expect(createQuickStudioCustomer({ name: "مخفی", mobile: "09123335555", phone: "02122223333" })).rejects.toThrow();
      expect(await row()).toBeDefined();
      expect(await row()).not.toHaveProperty("phone");
      await expect(updateStudioCustomer(id, { phone: null })).rejects.toThrow();
      await expect(updateStudioCustomer(id, { profileChanges: { phone: "" } })).rejects.toThrow();
      await updateStudioCustomer(id, { profileChanges: {} });
      expect(await current()).toBe("02122223333");
      await configure(true, false);
      await updateStudioCustomer(id, { profileChanges: { phone: "" } });
      expect(await current()).toBeNull();
    } finally {
      await saveAtelierConfig(actor, config);
      await db.update(customers).set({ phone: previous }).where(eq(customers.id, contract.customer.id));
    }
  });

  it("keeps draft customers in the directory alongside active customers, respecting project scope", async () => {
    const directory = async (projects: string[] | null) =>
      (await listContractCustomers(projects, false, [], [], "directory"))
        .find(client => client.id === contract.customer.studioCustomerId);
    const setStatus = (status: string) => db.update(studioContracts).set({ status }).where(eq(studioContracts.id, contract.id));
    try {
      for (const status of ["draft", "signed", "in_progress", "completed"]) {
        await setStatus(status);
        expect(await directory(null), status).toMatchObject({ name: contract.customer.name, total: null, remaining: null, canEdit: false });
        expect(await directory([]), status).toBeUndefined();
      }
      await setStatus("cancelled");
      expect(await directory(null)).toBeUndefined();
    } finally {
      await setStatus("signed");
    }
  });

  it("lists customers from signed, running and completed contracts only", async () => {
    const setStatus = (status: string) => db.update(studioContracts).set({ status }).where(eq(studioContracts.id, contract.id));
    try {
      for (const status of ["signed", "in_progress", "completed"]) {
        await setStatus(status);
        const row = (await listContractCustomers(null)).find(client => client.id === contract.customer.studioCustomerId);
        expect(row?.contractCount, status).toBeGreaterThanOrEqual(1);
      }
      for (const status of ["draft", "cancelled"]) {
        await setStatus(status);
        expect((await listContractCustomers(null)).some(client => client.id === contract.customer.studioCustomerId), status).toBe(false);
      }
    } finally {
      await setStatus("signed");
    }
  });

  it.each(["DAILY_VISIT_CREATED", "RESERVATION_CONVERTED_TO_DAILY_VISIT"])("rolls back a paid conversion at %s", async failure => {
    const audit = await import("@/services/audit");
    const originalLog = audit.logAuditEvent;
    const reservation = await saveReservation(actor, { title: "بازگشت تراکنش", date: tomorrow(), customerName: "آزمایش خطا", mobile: "0993" + Date.now().toString().slice(-7) });
    const key = "reservation-conversion:" + reservation.id;
    const balance = async () => (await db.select().from(accounts).where(eq(accounts.id, accountId)))[0].balance;
    const before = await balance();
    const spy = vi.spyOn(audit, "logAuditEvent").mockImplementation(async (...args) => {
      const id = await originalLog(...args);
      if (args[0] === failure) throw new Error("synthetic audit interruption");
      return id;
    });
    try {
      await expect(convertReservationToDailyVisit(actor, reservation.id, { price: 250000, paidAmount: 100000, accountId })).rejects.toThrow("synthetic audit interruption");
    } finally { spy.mockRestore(); }
    expect(await balance()).toBe(before);
    expect(await db.select().from(studioReservations).where(eq(studioReservations.id, reservation.id)))
      .toMatchObject([{ status: "pending", convertedVisitId: null }]);
    expect(await db.select().from(studioDailyVisits).where(eq(studioDailyVisits.idempotencyKey, key))).toHaveLength(0);
    expect(await db.select().from(invoices).where(eq(invoices.requestKey, "atelier-daily_visit:" + key))).toHaveLength(0);
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, reservation.id), eq(auditLogs.action, "RESERVATION_CONVERTED_TO_DAILY_VISIT")))).toHaveLength(0);
  });

  it.each(["transition", "commit"] as const)("rolls back a paid conversion when PostgreSQL rejects the %s", async phase => {
    const mobile = "0990" + Date.now().toString().slice(-7);
    const reservation = await saveReservation(actor, {
      title: "بازگشت تراکنش در پایگاه", date: tomorrow(), customerName: "آزمایش خطای پایگاه", mobile,
    });
    const equipment = await createStudioEquipment({ title: "تجهیز آزمون بازگشت", category: "camera", serialNumber: randomUUID(), currentHealthStatus: "healthy", locationType: "in_studio" });
    const [allocation] = await db.insert(equipmentReservations).values({
      equipmentId: equipment.id, studioReservationId: reservation.id,
      reservedFrom: reservation.reservedAt, reservedTo: new Date(+reservation.reservedAt + 3600000),
    }).returning();
    const [before] = await db.select({ balance: accounts.balance }).from(accounts).where(eq(accounts.id, accountId));
    const receipts = () => db.select({ id: payments.id }).from(payments).where(eq(payments.accountId, accountId)).orderBy(payments.id);
    const previousReceipts = await receipts();
    const key = "reservation-conversion:" + reservation.id;
    const invoiceKey = "atelier-daily_visit:" + key;
    await db.execute(sql`CREATE FUNCTION reject_synthetic_reservation_conversion() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic database conversion interruption' USING ERRCODE = 'P0001'; END;
    $$`);
    try {
      if (phase === "transition") {
        await db.execute(sql`CREATE TRIGGER reject_synthetic_reservation_conversion
          BEFORE UPDATE ON studio_reservations
          FOR EACH ROW WHEN (NEW.status = 'converted') EXECUTE FUNCTION reject_synthetic_reservation_conversion()`);
      } else {
        await db.execute(sql`CREATE CONSTRAINT TRIGGER reject_synthetic_reservation_conversion
          AFTER UPDATE ON studio_reservations DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW WHEN (NEW.status = 'converted') EXECUTE FUNCTION reject_synthetic_reservation_conversion()`);
      }
      const result = await convertReservationToDailyVisit(actor, reservation.id, { price: 250000, paidAmount: 100000, accountId })
        .then(() => null, (error: Error) => error);
      const databaseError = result?.cause ?? result;
      expect(databaseError).toMatchObject({ message: "synthetic database conversion interruption", code: "P0001" });
    } finally {
      await db.execute(sql`DROP TRIGGER IF EXISTS reject_synthetic_reservation_conversion ON studio_reservations`);
      await db.execute(sql`DROP FUNCTION reject_synthetic_reservation_conversion()`);
    }
    expect(await db.select({ balance: accounts.balance }).from(accounts).where(eq(accounts.id, accountId))).toEqual([before]);
    expect(await db.select().from(studioReservations).where(eq(studioReservations.id, reservation.id)))
      .toMatchObject([{ status: "pending", convertedVisitId: null }]);
    expect(await db.select().from(equipmentReservations).where(eq(equipmentReservations.id, allocation.id)))
      .toMatchObject([{ status: "reserved", studioReservationId: reservation.id }]);
    expect(await db.select().from(studioDailyVisits).where(eq(studioDailyVisits.idempotencyKey, key))).toHaveLength(0);
    expect(await db.select().from(invoices).where(eq(invoices.requestKey, invoiceKey))).toHaveLength(0);
    expect(await receipts()).toEqual(previousReceipts);
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, reservation.id), eq(auditLogs.action, "RESERVATION_CONVERTED_TO_DAILY_VISIT")))).toHaveLength(0);
  });

  it("reports incomplete historical links without repairing them or revealing them to limited roles", async () => {
    const { reservationConversionIssues } = await import("../src/services/studio/reconciliation");
    const id = randomUUID();
    await expect(reservationConversionIssues({ ...actor, permissions: new Set(["studio.finance.view"]) })).rejects.toMatchObject({ status: 403 });
    await db.insert(auditLogs).values([1, 2].map(() => ({ entityType: "studio_reservation", entityId: id, action: "RESERVATION_CONVERTED_TO_DAILY_VISIT", details: { dailyVisitId: randomUUID() } })));
    const issues = await reservationConversionIssues(actor);
    expect(issues.find(row => row.reservation_id === id)).toMatchObject({ events: 2, visit_id: null, invoice_id: null, link_mismatch: true });
    expect(await db.select().from(auditLogs).where(eq(auditLogs.entityId, id))).toHaveLength(2);
  });

  it("shows only contract customers and counts approved contracts on the Jalali calendar", async () => {
    const clients = await listContractCustomers(null);
    expect(clients.some((client) => client.id === contract.customer.studioCustomerId && client.contractCount >= 1)).toBe(true);
    const calendar = await getFinalCalendar(null);
    const dateKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(contract.programDate));
    expect(calendar.days.find((day) => day.date === dateKey)?.contracts.some((row) => row.id === contract.id)).toBe(true);
    expect(calendar.thresholds).toMatchObject({ light: 1, medium: 2, heavy: 3 });
  });


  it("lists official correction history read-only in newest-first order", async () => {
    await db.insert(auditLogs).values([
      {
        entityType: "studio_contract", entityId: contract.id, action: "ATELIER_OFFICIAL_PRESENTATION_CORRECTED",
        details: { schema: "atelier-official-revision-v1", serial: "0101", previousSnapshot: { templateVersion: "fardis-v1", studioName: "قدیم" }, nextSnapshot: { templateVersion: "fardis-v1", studioName: "میانی" }, changedFields: ["studioName"] },
        createdAt: new Date("2027-01-01T10:00:00.000Z"),
      },
      {
        entityType: "studio_contract", entityId: contract.id, action: "ATELIER_OFFICIAL_PRESENTATION_CORRECTED",
        details: { schema: "atelier-official-revision-v1", serial: "0101", previousSnapshot: { templateVersion: "fardis-v1", studioName: "میانی" }, nextSnapshot: { templateVersion: "fardis-v1", studioName: "جدید" }, changedFields: ["studioName"] },
        createdAt: new Date("2027-01-01T11:00:00.000Z"),
      },
    ]);
    const history = await listOfficialContractRevisions(actor, contract.id);
    expect(history.contractId).toBe(contract.id);
    expect(history.revisions).toHaveLength(2);
    expect(history.revisions[0].details).toMatchObject({ nextSnapshot: { studioName: "جدید" } });
    expect(history.revisions[1].details).toMatchObject({ nextSnapshot: { studioName: "میانی" } });
    expect(history.currentSnapshot).toEqual(contract.officialSnapshot);
    const selected = await getOfficialContractForPrint(actor, contract.id, history.revisions[0].id);
    expect(selected.snapshot).toMatchObject({ studioName: "جدید" });
    expect(selected.revisionId).toBe(history.revisions[0].id);
    const before = await db.select({ id: auditLogs.id }).from(auditLogs).where(eq(auditLogs.entityId, contract.id));
    const again = await getOfficialContractForPrint(actor, contract.id, history.revisions[1].id);
    const after = await db.select({ id: auditLogs.id }).from(auditLogs).where(eq(auditLogs.entityId, contract.id));
    expect(again.snapshot).toMatchObject({ studioName: "میانی" });
    expect(after.map(row => row.id)).toEqual(before.map(row => row.id));

    const archive = await listOfficialContractArchive(actor, contract.id);
    expect(archive.current.snapshot).toEqual(contract.officialSnapshot);
    expect(archive.revisions).toHaveLength(2);
    expect(archive.revisions[0]).toMatchObject({ serial: "0101", snapshot: { studioName: "جدید" }, source: "audit" });
    const archiveAfter = await db.select({ id: auditLogs.id }).from(auditLogs).where(eq(auditLogs.entityId, contract.id));
    expect(archiveAfter.map(row => row.id)).toEqual(before.map(row => row.id));
  });

  it("requires finance permission on the same project for both official history and archive", async () => {
    const { listContractAmendments } = await import("../src/services/studio/contractAmendment");
    const [target] = await db.select({ projectId: studioProjects.projectId }).from(studioContracts)
      .innerJoin(studioProjects, eq(studioContracts.studioProjectId, studioProjects.id)).where(eq(studioContracts.id, contract.id));
    if (!target?.projectId) throw new Error("Synthetic project fixture missing");
    const employeeId = randomUUID();
    const limited = { employeeId, employeeName: "کارمند محدود", permissions: new Set(["studio.contract.view"]) };
    await db.insert(employees).values({ id: employeeId, code: employeeId, name: limited.employeeName, mobile: employeeId });
    try {
      await db.insert(employeeProjectAssignments).values({ employeeId, projectId: target.projectId });
      await expect(listOfficialContractRevisions(limited, contract.id)).rejects.toMatchObject({ status: 403 });
      await expect(listContractAmendments(limited, contract.id)).rejects.toMatchObject({ status: 403 });
      await expect(listOfficialContractArchive(limited, contract.id)).rejects.toMatchObject({ status: 403 });
      await expect(getOfficialContractForPrint(limited, contract.id)).rejects.toMatchObject({ status: 403 });

      limited.permissions.add("studio.finance.view");
      await expect(listContractAmendments(limited, contract.id)).resolves.toMatchObject({ amendments: [], hasMore: false });
      await expect(listOfficialContractArchive(limited, contract.id)).resolves.toMatchObject({ contractId: contract.id });
      await db.update(employeeProjectAssignments).set({ permissionSet: { "studio.finance.view": false } })
        .where(eq(employeeProjectAssignments.employeeId, employeeId));
      await expect(listOfficialContractRevisions(limited, contract.id)).rejects.toMatchObject({ status: 403 });
      await expect(listContractAmendments(limited, contract.id)).rejects.toMatchObject({ status: 403 });
    } finally {
      await db.delete(employees).where(eq(employees.id, employeeId));
    }
  });

  it("keeps issued print available throughout the approved lifecycle and rejects cancelled records", async () => {
    const { listContracts } = await import("../src/services/studio/finalWorkflow");
    const [existing] = await db.select({
      status: studioContracts.status, officialSerial: studioContracts.officialSerial, officialSnapshot: studioContracts.officialSnapshot,
    }).from(studioContracts).where(eq(studioContracts.id, contract.id));
    const snapshot = { templateVersion: "fardis-v1", studioName: "آزمایش گردش سند" };
    const serial = existing.officialSerial ?? "9259";
    try {
      for (const status of ["in_progress", "completed"]) {
        await db.update(studioContracts).set({ status, officialSerial: serial, officialSnapshot: snapshot })
          .where(eq(studioContracts.id, contract.id));
        expect((await listContracts("active", null, false, { search: contract.contractNumber })).map(row => row.status)).toContain(status);
        await expect(getOfficialContractForPrint(actor, contract.id)).resolves.toMatchObject({ serial, snapshot });
      }
      await db.update(studioContracts).set({ status: "cancelled" }).where(eq(studioContracts.id, contract.id));
      expect((await listContracts("active", null, false, { search: contract.contractNumber })).some(row => row.id === contract.id)).toBe(false);
      await expect(getOfficialContractForPrint(actor, contract.id)).rejects.toMatchObject({ status: 409 });
    } finally {
      await db.update(studioContracts).set(existing).where(eq(studioContracts.id, contract.id));
    }
  });

  it("keeps the exact Persian menu order and one responsive left-side navigation", () => {
    const layout = readFileSync(new URL("../src/components/layout/AppLayout.tsx", import.meta.url), "utf8");
    const expected = ["داشبورد", "قرارداد", "مراجعات روزانه", "رزرو", "برنامه ریزی", "تقویم", "مشتریان", "پرسنل", "تجهیزات", "مالی و گزارش‌ها", "اعلانات", "دستیار هوش مصنوعی", "تنظیمات"];
    const indexes = expected.map((label) => layout.indexOf(`label: "${label}"`));
    expect(indexes.every((index) => index >= 0)).toBe(true);
    expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
    expect((layout.match(/const NAVIGATION/g) || [])).toHaveLength(1);
    expect(layout).toContain("fixed bottom-0 left-0 top-0");
    expect(layout).toContain("-translate-x-full");
    expect(layout).toContain("lg:ml-[17rem]");
    for (const forbidden of ["سرنخ‌ها و CRM", "Workboard", "Project 360", "مواد اولیه", "BOM", "تولید", "انبار", "سفارشات"]) expect(layout).not.toContain(forbidden);
  });

  it("reports real dashboard aggregates and redacts finance when access is missing", async () => {
    const visible = await getFinalDashboard(null, true, { actor });
    const hidden = await getFinalDashboard(null, false, { actor });
    expect(visible.overview.finance?.summary.liquidity).toBe((await getAtelierFinanceCenter()).summary.liquidity);
    expect(visible.overview.finance?.analytics.months).toHaveLength(12);
    expect(visible.overview.contractCount).toBeGreaterThan(0);
    expect(hidden.overview.finance).toBeNull();
    expect(hidden.overview.recentContracts.every((row) => row.totalAmount === null)).toBe(true);
    expect(hidden.overview.activities.some((row) => row.id.startsWith("receipt:"))).toBe(false);
  });


  it("reproduces official HTML from a selected immutable snapshot", () => {
    const base = {
      templateVersion: "fardis-v1", studioName: "آتلیه قدیم", studioManager: "", license: "",
      studioContact: "", customerName: "مشتری تست", customerAddress: "", customerMobile: "09120000000",
      contractDate: "۱۴۰۳/۰۱/۰۱", totalNumber: "۱۰۰٬۰۰۰", totalWords: "صد هزار ریال",
    } as any;
    const selected = { ...base, studioName: "آتلیه نسخه دوم" };
    const previousHtml = renderOfficialContract(base, "0101", ["aW1hZ2Ux", "aW1hZ2Uy"], "synthetic-contract");
    const selectedHtml = renderOfficialContract(selected, "0101", ["aW1hZ2Ux", "aW1hZ2Uy"], "synthetic-contract");
    expect(selectedHtml).not.toBe(previousHtml);
    expect(selectedHtml).toContain("آتلیه نسخه دوم");
    expect(selectedHtml).not.toContain("آتلیه قدیم");
    expect(selectedHtml).toContain('data-field="studioName"');
  });

  it("collects issued structured documents with versioned history from the isolated database", async () => {
    const { collectStructuredOfficial } = await import("../src/services/offlineExport");
    const [existing] = await db.select().from(studioContracts).where(eq(studioContracts.id, contract.id));
    const stored = { templateVersion: "fardis-v1", customerName: "فعلی ساختگی" };
    const historyId = randomUUID();
    const serial = existing.officialSerial ?? "9371";
    await db.update(studioContracts).set({ officialSerial: serial, officialSnapshot: stored })
      .where(eq(studioContracts.id, existing.id));
    await db.insert(auditLogs).values({
      id: historyId, entityType: "studio_contract", entityId: existing.id, action: "ATELIER_OFFICIAL_PRESENTATION_CORRECTED",
      details: { schema: "atelier-official-revision-v1", serial, nextSnapshot: { ...stored, customerName: "تاریخی ساختگی" } },
    });
    const client = await pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const data = {
        contracts: [{ id: existing.id, status: "signed", serial }],
        finance: [{ id: existing.id, kind: "contract" }],
      };
      const jpeg = Buffer.from([255, 216, 128, 255, 217]);
      const { archive, coverage } = await collectStructuredOfficial(client, data, 5000, async () => [jpeg, jpeg]);
      expect(archive?.documents[0]).toMatchObject({ contractId: existing.id, revision: "current", values: stored });
      expect(archive?.documents.find(row => row.revision === historyId)?.values.customerName).toBe("تاریخی ساختگی");
      expect(archive?.template.pages).toHaveLength(2);
      expect(coverage).toEqual({
        included: archive?.documents.length, missingSerial: 0, missingSnapshot: 0, missingTemplate: 0,
      });
      await client.query("COMMIT");
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await db.delete(auditLogs).where(eq(auditLogs.id, historyId));
      await db.update(studioContracts).set({ officialSerial: existing.officialSerial, officialSnapshot: existing.officialSnapshot })
        .where(eq(studioContracts.id, existing.id));
    }
  });

  it("keeps matched corrected invoices and excludes cancelled, reversed, and cross-customer invoices offline", async () => {
    const { collect } = await import("../src/services/offlineExport");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows: [source] } = await client.query(`
        SELECT i.id, i.grand_total, i.paid_amount, i.balance_due, p.project_id, c.id AS contract
        FROM invoices i JOIN studio_contracts c ON c.invoice_id=i.id
        JOIN studio_projects p ON p.id=c.studio_project_id
        WHERE c.id=$1 AND c.status='signed'
      `, [contract.id]);
      expect(source?.project_id).toBeTruthy();
      const limited = { ...actor, permissions: new Set(["studio.finance.view"]) };
      const exported = async (viewer: EmployeeContext) =>
        (await collect(client, viewer, ["finance"], new Date().toISOString())).data.finance;
      await client.query("UPDATE invoices SET status='corrected', invoice_discount=12000 WHERE id=$1", [source.id]);
      expect((await exported(limited))?.some(row => row.id === source.id)).toBe(false);
      await client.query(`
        INSERT INTO employee_project_assignments (employee_id,project_id,permission_set)
        VALUES ($1,$2,'{}') ON CONFLICT (employee_id,project_id)
        DO UPDATE SET status='active', permission_set=excluded.permission_set
      `, [limited.employeeId, source.project_id]);
      expect((await exported(limited))?.find(row => row.id === source.id)).toMatchObject({
        kind: "invoice", status: "corrected", contractId: source.contract,
        amount: String(source.grand_total), paid: String(source.paid_amount),
        balance: String(source.balance_due), discount: "12000.00",
      });
      for (const status of ["in_progress", "completed"]) {
        await client.query("UPDATE studio_contracts SET status=$2 WHERE id=$1", [source.contract, status]);
        expect((await exported(limited))?.find(row => row.id === source.id)?.status).toBe("corrected");
      }
      for (const status of ["cancelled", "reversed"]) {
        await client.query("UPDATE invoices SET status=$2 WHERE id=$1", [source.id, status]);
        expect((await exported(limited))?.some(row => row.id === source.id)).toBe(false);
      }
      const { rows: [foreign] } = await client.query("SELECT id FROM customers WHERE id<>(SELECT customer_id FROM invoices WHERE id=$1) LIMIT 1", [source.id]);
      expect(foreign?.id).toBeTruthy();
      await client.query("UPDATE invoices SET status='corrected', customer_id=$2 WHERE id=$1", [source.id, foreign.id]);
      expect((await exported(limited))?.some(row => row.id === source.id)).toBe(false);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("uses shared name-based financial controls and a portal calendar", () => {
    const finance = readFileSync(new URL("../src/components/atelier/AtelierFinanceView.tsx", import.meta.url), "utf8");
    const controls = readFileSync(new URL("../src/components/atelier/FinanceControls.tsx", import.meta.url), "utf8");
    const calendar = readFileSync(new URL("../src/components/ui/JalaliDatePicker.tsx", import.meta.url), "utf8");
    const reservations = readFileSync(new URL("../src/components/atelier/SimpleRecordsView.tsx", import.meta.url), "utf8");
    expect(finance).toContain('"اقساط"');
    expect(finance).not.toContain("شناسه حساب");
    expect(controls).toContain("موجودی");
    expect(calendar).toContain("createPortal");
    expect((reservations.match(/لغو و حذف رزرو|تکمیل شده و حذف/g) || [])).toHaveLength(0);
  });
});
