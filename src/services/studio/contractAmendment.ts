import { createHash } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, equipmentReservations, invoiceItems, invoices, payments, rentalEquipment, studioContractItems, studioContracts, studioInstallmentAllocations, studioInstallments, studioPlanningPersonnel, studioProjects } from "@/db/schema";
import { ApiError, assertUuid } from "@/lib/apiError";
import { fixedMoney, moneyUnits, parseContractPlan, splitInstallments } from "@/lib/contractPaymentPlan";
import { canAccessPermission, type EmployeeContext } from "@/services/access";
import { recordOf } from "@/lib/officialContract";
import { parseReportDateParam } from "@/lib/dateUtils";
import { createOfficialRevision, readVerifiedInitialReceipt, updateOfficialFinancialSnapshot } from "./officialContract";
import { logAuditEvent } from "@/services/audit";

export type AmendmentPrice = {
  items: { itemId?: string; title?: string; quantity: string; unitPrice: string }[];
  discountAmount: string;
  expectedDeposit: string;
  paymentPlan?: { expectedDeposit: string; dueDates: string[] };
  useExistingInstallmentDates?: boolean;
};

function units(value: string) {
  if (typeof value !== "string" || !/^\d{1,13}(?:\.\d{1,2})?$/.test(value)) {
    throw new ApiError(422, "مبلغ یا تعداد را با حداکثر دو رقم اعشار وارد کنید.");
  }
  return moneyUnits(value, "مبلغ اصلاحیه");
}

// The agreement is separate from completed receipts. Never create a receipt from an agreed deposit.
export function amendmentAmounts(previous: string, receipts: string[], proposal: AmendmentPrice) {
  if (!Array.isArray(proposal.items) || !proposal.items.length || proposal.items.length > 50)
    throw new ApiError(422, "تعداد ردیف‌های اصلاحیه معتبر نیست.");
  const zero = BigInt(0), hundred = BigInt(100);
  const subtotal = proposal.items.reduce((sum, item) => {
    const quantity = units(item?.quantity);
    if (item.title !== undefined && typeof item.title !== "string") {
      throw new ApiError(422, "عنوان ردیف اصلاحیه معتبر نیست.");
    }
    const product = quantity * units(item?.unitPrice);
    if (!quantity || quantity > BigInt(1000000) || product % hundred !== zero)
      throw new ApiError(422, "تعداد یا دقت مبلغ ردیف معتبر نیست.");
    return sum + product / hundred;
  }, zero);
  const discount = units(proposal.discountAmount);
  const total = subtotal - discount;
  if (subtotal >= BigInt("1000000000000000") || total < zero || units(proposal.expectedDeposit) > total)
    throw new ApiError(422, "جمع، تخفیف یا بیعانهٔ توافقی معتبر نیست.");
  const received = receipts.reduce((sum, amount) => sum + units(amount), zero);
  const delta = total - units(previous);
  return {
    previous: fixedMoney(units(previous)), subtotal: fixedMoney(subtotal), total: fixedMoney(total),
    difference: delta < zero ? "-" + fixedMoney(-delta) : fixedMoney(delta),
    expectedDeposit: fixedMoney(units(proposal.expectedDeposit)), received: fixedMoney(received),
    outstanding: fixedMoney(total > received ? total - received : zero),
    credit: fixedMoney(received > total ? received - total : zero),
  };
}

type ContractItem = typeof studioContractItems.$inferSelect;
type AmendmentTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

function planItemChanges(contractId: string, proposal: AmendmentPrice, itemRows: ContractItem[]) {
  const previousItems = new Map(itemRows.map(item => [item.id, item]));
  const retainedIds = new Set<string>();
  const reshapedIds: string[] = [];
  const items = proposal.items.map((item, position) => {
    if (item.itemId === undefined) {
      return { contractId, title: item.title?.trim() || `اصلاحیه ${position + 1}`, quantity: item.quantity, unitPrice: item.unitPrice, position };
    }
    assertUuid(item.itemId);
    const previous = previousItems.get(item.itemId);
    if (!previous || retainedIds.has(previous.id)) {
      throw new ApiError(422, "شناسهٔ ردیف حفظ‌شده معتبر نیست یا تکرار شده است.");
    }
    const title = item.title === undefined || item.title === previous.title ? previous.title : item.title.trim();
    if (!title) throw new ApiError(422, "عنوان ردیف حفظ‌شده الزامی است.");
    const quantity = fixedMoney(units(item.quantity));
    if (title !== previous.title || units(quantity) !== units(previous.quantity)) reshapedIds.push(previous.id);
    retainedIds.add(previous.id);
    return {
      id: previous.id, contractId, title, quantity, unitPrice: item.unitPrice,
      position, description: previous.description, notes: previous.notes,
    };
  });
  const removed = itemRows.filter(item => !retainedIds.has(item.id));
  return { items, removed, reshapedIds };
}

async function readItemDependencies(tx: AmendmentTransaction, itemIds: string[]) {
  if (!itemIds.length) return [];

  const planning = await tx.selectDistinct({ itemId: studioPlanningPersonnel.contractItemId })
    .from(studioPlanningPersonnel).where(inArray(studioPlanningPersonnel.contractItemId, itemIds));
  const reservations = await tx.selectDistinct({ itemId: equipmentReservations.contractItemId })
    .from(equipmentReservations).where(inArray(equipmentReservations.contractItemId, itemIds));
  const rentals = await tx.selectDistinct({ itemId: rentalEquipment.contractItemId })
    .from(rentalEquipment).where(inArray(rentalEquipment.contractItemId, itemIds));
  return [
    ...planning.map(row => ({ ...row, type: "personnel" as const })),
    ...reservations.map(row => ({ ...row, type: "equipment" as const })),
    ...rentals.map(row => ({ ...row, type: "rental" as const })),
  ];
}

async function planInstallmentChanges(
  tx: AmendmentTransaction, contractId: string, proposal: AmendmentPrice,
  amounts: ReturnType<typeof amendmentAmounts>, lock: boolean,
) {
  const query = tx.select().from(studioInstallments).where(eq(studioInstallments.contractId, contractId))
    .orderBy(studioInstallments.position, studioInstallments.id);
  const existing = await (lock ? query.for("update") : query);
  const previous = existing.map(row => ({ title: row.title, amount: row.amount, dueDate: row.dueDate.toISOString() }));
  if (proposal.useExistingInstallmentDates !== undefined && typeof proposal.useExistingInstallmentDates !== "boolean") {
    throw new ApiError(422, "انتخاب حفظ سررسیدها معتبر نیست.");
  }
  if (proposal.useExistingInstallmentDates && proposal.paymentPlan) {
    throw new ApiError(422, "حفظ سررسیدها با ارسال برنامهٔ تازه هم‌زمان مجاز نیست.");
  }
  if (existing.length && !proposal.paymentPlan && !proposal.useExistingInstallmentDates) {
    return { previous, proposed: [], preserved: false, blocker: "این قرارداد برنامه اقساط دارد. حفظ سررسیدها یا برنامهٔ جدید را مشخص کنید." };
  }
  const plan = proposal.paymentPlan ? parseContractPlan(proposal.paymentPlan, amounts.total) : null;
  if (plan && plan.expectedDeposit !== amounts.expectedDeposit) {
    throw new ApiError(422, "بیعانهٔ برنامهٔ پرداخت با بیعانهٔ توافقی اصلاحیه یکسان نیست.");
  }
  const dueDates = proposal.useExistingInstallmentDates ? previous.map(item => item.dueDate) : plan?.dueDates ?? [];
  if (existing.length && amounts.previous === amounts.total &&
      dueDates.length === previous.length && dueDates.every((date, index) => date === previous[index].dueDate)) {
    return { previous, proposed: previous, preserved: true, blocker: null };
  }
  const proposed = splitInstallments(amounts.total, amounts.received, dueDates);
  if (existing.length) {
    const [allocation] = await tx.select({ id: studioInstallmentAllocations.id }).from(studioInstallmentAllocations)
      .where(inArray(studioInstallmentAllocations.installmentId, existing.map(row => row.id))).limit(1);
    if (allocation) {
      return { previous, proposed, preserved: false, blocker: "برای این قرارداد تخصیص پرداخت به قسط وجود دارد و بازسازی خودکار مجاز نیست." };
    }
  }
  return { previous, proposed, preserved: false, blocker: null };
}

function confirmationSnapshot(
  contract: typeof studioContracts.$inferSelect, proposal: AmendmentPrice,
  amounts: ReturnType<typeof amendmentAmounts>, installments: Awaited<ReturnType<typeof planInstallmentChanges>>,
) {
  return createHash("sha256").update(JSON.stringify([
    contract.id, contract.updatedAt.toISOString(),
    proposal.items.map(item => [item.itemId, item.title, item.quantity, item.unitPrice]),
    proposal.discountAmount, proposal.expectedDeposit, proposal.paymentPlan?.expectedDeposit,
    proposal.paymentPlan?.dueDates, proposal.useExistingInstallmentDates, amounts, installments,
  ])).digest("hex");
}

function assertItemShapeAllowed(
  reshapedIds: string[], dependencies: Awaited<ReturnType<typeof readItemDependencies>>,
) {
  const reshaped = new Set(reshapedIds);
  if (dependencies.some(link => link.itemId && reshaped.has(link.itemId))) {
    throw new ApiError(409, "نام و تعداد قلم دارای وابستگی قابل تغییر نیست. قیمت یا ترتیب آن را تغییر دهید.");
  }
}

export async function previewAmendmentAmounts(actor: EmployeeContext, id: string, proposal: AmendmentPrice) {
  requireAmendmentPermission(actor);
  assertUuid(id);
  return db.transaction(async tx => {
    const [row] = await tx.select({ contract: studioContracts, invoice: invoices }).from(studioContracts)
      .innerJoin(invoices, eq(invoices.id, studioContracts.invoiceId))
      .where(eq(studioContracts.id, id)).limit(1);
    if (!row || !["signed", "in_progress", "completed"].includes(row.contract.status) || !["issued", "corrected"].includes(row.invoice.status))
      throw new ApiError(409, "قرارداد تأییدشده با فاکتور فعال یافت نشد.");
    const posted = await tx.select({ amount: payments.amount, kind: payments.paymentType }).from(payments)
      .where(and(eq(payments.invoiceId, row.invoice.id), eq(payments.status, "completed")));
    const preview = amendmentAmounts(row.contract.totalAmount, posted.map(p => p.amount), proposal);
    if (posted.some(p => p.kind !== "customer_receipt")
      || units(row.invoice.grandTotal) !== units(preview.previous)
      || units(row.invoice.paidAmount) !== units(preview.received)
      || units(row.invoice.balanceDue) !== outstandingUnits(preview.previous, preview.received))
      throw new ApiError(409, "فاکتور و دریافت‌ها پیش از اصلاح باید تطبیق داده شوند.");
    const lines = await tx.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, row.invoice.id));
    assertAmendableInvoiceItems(row.invoice, lines);
    const itemRows = await tx.select().from(studioContractItems)
      .where(eq(studioContractItems.contractId, id)).orderBy(studioContractItems.position, studioContractItems.id);
    const { items, removed, reshapedIds } = planItemChanges(id, proposal, itemRows);
    const dependencies = await readItemDependencies(tx, itemRows.map(item => item.id));
    assertItemShapeAllowed(reshapedIds, dependencies);
    const linksByItem = new Map<string, Set<"personnel" | "equipment" | "rental">>();
    for (const link of dependencies) {
      if (!link.itemId) continue;
      const types = linksByItem.get(link.itemId) ?? new Set();
      types.add(link.type);
      linksByItem.set(link.itemId, types);
    }
    const installmentChanges = await planInstallmentChanges(tx, id, proposal, preview, false);
    return {
      ...preview, installmentChanges, confirmationSnapshot: confirmationSnapshot(row.contract, proposal, preview, installmentChanges), invoiceId: row.invoice.id, revision: row.contract.updatedAt.toISOString(),
      itemChanges: {
        proposed: items.map(item => ({
          itemId: item.id ?? null, title: item.title, quantity: fixedMoney(units(item.quantity)),
          unitPrice: fixedMoney(units(item.unitPrice)), dependencies: item.id ? [...(linksByItem.get(item.id) ?? [])] : [],
        })),
        removed: removed.map(item => ({
          itemId: item.id, title: item.title, dependencies: [...(linksByItem.get(item.id) ?? [])],
        })),
        removalBlocked: removed.some(item => linksByItem.has(item.id)),
      },
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}


export type ContractAmendmentInput = AmendmentPrice & {
  expectedRevision: string;
  reason: string;
  requestKey: string;
  confirmationSnapshot?: string;
};

function requireAmendmentPermission(actor: EmployeeContext) {
  if (!actor.permissions.has("*")) {
    throw new ApiError(403, "دسترسی ثبت اصلاح قرارداد وجود ندارد.");
  }
}

function outstandingUnits(total: string, received: string) {
  const amount = units(total) - units(received);
  return amount > BigInt(0) ? amount : BigInt(0);
}

function amendmentStatus(received: string, total: string) {
  const r = units(received), t = units(total);
  return r === BigInt(0) ? "unpaid" : r >= t ? "paid" : "partial";
}

function assertAmendableInvoiceItems(
  invoice: typeof invoices.$inferSelect,
  items: (typeof invoiceItems.$inferSelect)[],
) {
  const zero = BigInt(0);
  if (!items.length || invoice.employeeId || invoice.intermediaryEmployeeId ||
      [invoice.taxTotal, invoice.lineDiscountsTotal, invoice.cogsTotal].some(value => units(value ?? "0") !== zero) ||
      items.some(item => !item.isCustom || item.productId ||
        units(item.lineCogs) !== zero || units(item.discountAmount ?? "0") !== zero) ||
      items.reduce((sum, item) => sum + units(item.lineTotal), zero) !== units(invoice.subtotal)) {
    throw new ApiError(409, "اقلام فاکتور پیش از اصلاح به تطبیق مالی نیاز دارند.");
  }
}

export async function listContractAmendments(actor: EmployeeContext, contractId: string, page = 1) {
  assertUuid(contractId);
  const pageSize = 25;
  return db.transaction(async tx => {
    const [contract] = await tx.select({ projectId: studioProjects.projectId }).from(studioContracts)
      .innerJoin(studioProjects, eq(studioProjects.id, studioContracts.studioProjectId))
      .where(eq(studioContracts.id, contractId)).limit(1);
    if (!contract) throw new ApiError(404, "قرارداد یافت نشد.");
    if (!await canAccessPermission(actor, "studio.contract.view", contract.projectId, tx) ||
        !await canAccessPermission(actor, "studio.finance.view", contract.projectId, tx)) {
      throw new ApiError(403, "مشاهدهٔ سوابق اصلاحیه به مجوز مشاهدهٔ قرارداد و اطلاعات مالی همان پروژه نیاز دارد.");
    }
    const rows = await tx.select({ id: auditLogs.id, actor: auditLogs.userName, createdAt: auditLogs.createdAt, details: auditLogs.details })
      .from(auditLogs).where(and(eq(auditLogs.entityType, "studio_contract"), eq(auditLogs.entityId, contractId),
        eq(auditLogs.action, "ATELIER_CONTRACT_AMENDED"))).orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(pageSize + 1).offset((page - 1) * pageSize);
    return {
      hasMore: rows.length > pageSize,
      amendments: rows.slice(0, pageSize).map(({ details, ...row }) => {
        const data = recordOf(details);
        const string = (key: string) => typeof data[key] === "string" ? data[key] as string : null;
        const lines = (key: string) => Array.isArray(data[key]) ? data[key].map(recordOf).map(item => ({
          title: typeof item.productNameSnapshot === "string" ? item.productNameSnapshot : "",
          quantity: typeof item.quantity === "string" ? item.quantity : null,
          unitPrice: typeof item.unitPrice === "string" ? item.unitPrice : null,
          total: typeof item.lineTotal === "string" ? item.lineTotal : null,
        })) : [];
        return { ...row, reason: string("reason"), previous: string("previous"), next: string("next"),
          received: string("received"), outstanding: string("outstanding"), credit: string("credit"),
          invoiceId: string("invoiceId"), officialSerial: string("officialSerial"), officialRevisionId: string("officialRevisionId"),
          previousInvoiceItems: lines("previousInvoiceItems"), updatedInvoiceItems: lines("updatedInvoiceItems"),
        };
      }),
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function applyContractAmendment(
  actor: EmployeeContext,
  contractId: string,
  input: ContractAmendmentInput,
) {
  requireAmendmentPermission(actor);
  assertUuid(contractId);
  if (!input || typeof input.reason !== "string" || input.reason.trim().length < 3 || input.reason.length > 500) {
    throw new ApiError(422, "دلیل اصلاح قرارداد الزامی است.");
  }
  if (typeof input.requestKey !== "string" || !/^[A-Za-z0-9._:-]{8,160}$/.test(input.requestKey)) {
    throw new ApiError(422, "کلید یکتای اصلاح قرارداد معتبر نیست.");
  }
  return db.transaction(async tx => {
    const [row] = await tx.select({ contract: studioContracts, invoice: invoices })
      .from(studioContracts).innerJoin(invoices, eq(invoices.id, studioContracts.invoiceId))
      .where(eq(studioContracts.id, contractId)).for("update").limit(1);
    if (!row) throw new ApiError(409, "قرارداد تأییدشده با فاکتور فعال یافت نشد.");
    const [prior] = await tx.select({ details: auditLogs.details })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "ATELIER_CONTRACT_AMENDED"), eq(auditLogs.entityId, contractId), sql`(${auditLogs.details}->>'requestKey') = ${input.requestKey}`))
      .limit(1);
    if (prior) return { idempotent: true, details: prior.details };

    if (!["signed", "in_progress", "completed"].includes(row.contract.status) || !["issued", "corrected"].includes(row.invoice.status)) {
      throw new ApiError(409, "قرارداد تأییدشده با فاکتور فعال یافت نشد.");
    }
    if (row.contract.updatedAt.toISOString() !== input.expectedRevision) {
      throw new ApiError(409, "قرارداد پس از پیش‌نمایش تغییر کرده است. پیش‌نمایش تازه بگیرید.", "AI_RECORD_REVISION_CHANGED");
    }
    const posted = await tx.select({ amount: payments.amount, kind: payments.paymentType })
      .from(payments).where(and(eq(payments.invoiceId, row.invoice.id), eq(payments.status, "completed")));
    if (posted.some(p => p.kind !== "customer_receipt")
      || units(row.invoice.grandTotal) !== units(row.contract.totalAmount)
      || units(row.invoice.paidAmount) !== posted.reduce((sum, p) => sum + units(p.amount), BigInt(0))
      || units(row.invoice.balanceDue) !== outstandingUnits(row.contract.totalAmount, row.invoice.paidAmount)) {
      throw new ApiError(409, "فاکتور و دریافت‌ها پیش از اصلاح باید تطبیق داده شوند.");
    }
    const preview = amendmentAmounts(row.contract.totalAmount, posted.map(p => p.amount), input);
    const itemRows = await tx.select().from(studioContractItems)
      .where(eq(studioContractItems.contractId, contractId)).for("update");
    const { items, removed, reshapedIds } = planItemChanges(contractId, input, itemRows);
    const removedIds = removed.map(item => item.id);
    const dependencies = await readItemDependencies(tx, [...removedIds, ...reshapedIds]);
    assertItemShapeAllowed(reshapedIds, dependencies);
    if (dependencies.some(row => row.type === "personnel")) {
      throw new ApiError(409, "این قرارداد تخصیص برنامه‌ریزی دارد و پیش از اصلاح باید برنامه‌ریزی آن بررسی شود.");
    }
    if (dependencies.length) {
      throw new ApiError(409, "این قرارداد وابستگی تجهیز یا اجاره دارد و اقلام آن باید در مسیر حفظ وابستگی‌ها اصلاح شوند.");
    }
    const installmentChanges = await planInstallmentChanges(tx, contractId, input, preview, true);
    if (installmentChanges.blocker) throw new ApiError(409, installmentChanges.blocker);
    if (input.confirmationSnapshot !== undefined &&
        input.confirmationSnapshot !== confirmationSnapshot(row.contract, input, preview, installmentChanges)) {
      throw new ApiError(409, "اطلاعات اصلاحیه پس از پیش‌نمایش تغییر کرده است. پیش‌نمایش تازه بگیرید.");
    }
    const schedule = installmentChanges.proposed;

    const previousInvoiceItems = await tx.select().from(invoiceItems)
      .where(eq(invoiceItems.invoiceId, row.invoice.id)).orderBy(invoiceItems.createdAt, invoiceItems.id).for("update");
    assertAmendableInvoiceItems(row.invoice, previousInvoiceItems);
    const updatedInvoiceItems = items.map(item => {
      const lineTotal = fixedMoney(units(item.quantity) * units(item.unitPrice) / BigInt(100));
      return {
        invoiceId: row.invoice.id, productNameSnapshot: item.title, isCustom: true, customNotes: item.description || item.notes || null,
        quantity: item.quantity, unitPrice: item.unitPrice, lineTotal, lineCogs: "0.00", lineProfit: lineTotal,
      };
    });
    if (removedIds.length) await tx.delete(studioContractItems).where(inArray(studioContractItems.id, removedIds));
    const newItems = items.filter(item => !item.id);
    if (newItems.length) await tx.insert(studioContractItems).values(newItems);
    for (const item of items) {
      if (item.id) {
        await tx.update(studioContractItems).set({ title: item.title, quantity: item.quantity, unitPrice: item.unitPrice, position: item.position, updatedAt: new Date() })
          .where(eq(studioContractItems.id, item.id));
      }
    }
    await tx.delete(invoiceItems).where(eq(invoiceItems.invoiceId, row.invoice.id));
    await tx.insert(invoiceItems).values(updatedInvoiceItems);
    if (!installmentChanges.preserved && (installmentChanges.previous.length || schedule.length)) {
      await tx.delete(studioInstallments).where(eq(studioInstallments.contractId, contractId));
      if (schedule.length) {
        await tx.insert(studioInstallments).values(schedule.map((item, position) => ({
          contractId, title: item.title, amount: item.amount, dueDate: new Date(item.dueDate), position,
          createdAt: new Date(), updatedAt: new Date(),
        })));
      }
    }
    const officialSerial = row.contract.officialSerial;
    const previousSnapshot = row.contract.officialSnapshot;
    let officialRevisionId: string | null = null;
    let officialSnapshot = previousSnapshot;
    const auditContext = { userId: actor.employeeId, employeeId: actor.employeeId, userName: actor.employeeName };
    if (officialSerial && previousSnapshot) {
      const currentReceipt = await readVerifiedInitialReceipt(tx, row.contract, preview.received);
      const refreshed = updateOfficialFinancialSnapshot(previousSnapshot, {
        amount: preview.total, paid: currentReceipt, plan: { expectedDeposit: preview.expectedDeposit, dueDates: schedule.map(item => item.dueDate) },
        installments: schedule, mainEvent: parseReportDateParam(previousSnapshot.weddingDate ?? null) ?? row.contract.programDate,
      });
      const changedFields = [...new Set([...Object.keys(previousSnapshot), ...Object.keys(refreshed)])]
        .filter(field => previousSnapshot[field] !== refreshed[field]);
      const [existingRevision] = await tx.select({ id: auditLogs.id }).from(auditLogs)
        .where(and(eq(auditLogs.entityType, "studio_contract"), eq(auditLogs.entityId, contractId),
          eq(auditLogs.action, "ATELIER_OFFICIAL_PRESENTATION_CORRECTED"),
          sql`${auditLogs.details}->>'serial' = ${officialSerial}`,
          sql`${auditLogs.details}->'nextSnapshot' = ${JSON.stringify(previousSnapshot)}::jsonb`))
        .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id)).limit(1);
      officialRevisionId = existingRevision?.id ?? null;
      if (changedFields.length) {
        const revision = (nextSnapshot: typeof refreshed, fields: string[]) => createOfficialRevision({
          serial: officialSerial, previousSnapshot, nextSnapshot, changedFields: fields,
          previousUpdatedAt: row.contract.updatedAt.toISOString(), reason: input.reason.trim(),
        });
        if (!existingRevision) {
          await logAuditEvent("ATELIER_OFFICIAL_PRESENTATION_CORRECTED", "studio_contract", contractId,
            revision(previousSnapshot, []), auditContext, tx);
        }
        officialRevisionId = await logAuditEvent("ATELIER_OFFICIAL_PRESENTATION_CORRECTED", "studio_contract", contractId,
          revision(refreshed, changedFields), auditContext, tx);
        officialSnapshot = refreshed;
      }
    }
    await tx.update(studioContracts).set({
      totalAmount: preview.total, discountAmount: input.discountAmount, depositAmount: input.expectedDeposit,
      installmentsCount: schedule.length || 1, officialSnapshot, updatedAt: new Date(),
      typeMetadata: {
        ...((row.contract.typeMetadata ?? {}) as Record<string, unknown>),
        __paymentPlan: { expectedDeposit: preview.expectedDeposit, dueDates: schedule.map(item => item.dueDate) },
      },
    }).where(eq(studioContracts.id, contractId));
    await tx.update(studioProjects).set({ totalContractValue: preview.total, updatedAt: new Date() })
      .where(eq(studioProjects.id, row.contract.studioProjectId));
    const paymentStatus = amendmentStatus(preview.received, preview.total);
    await tx.update(invoices).set({
      subtotal: preview.subtotal, invoiceDiscount: input.discountAmount, grandTotal: preview.total,
      grossProfitTotal: preview.total,
      paidAmount: preview.received, balanceDue: preview.outstanding, paymentStatus,
      settlementDate: paymentStatus === "paid" ? row.invoice.settlementDate ?? new Date() : null,
      updatedAt: new Date(),
    }).where(eq(invoices.id, row.invoice.id));
    const details = {
      officialSerial, officialRevisionId,
      requestKey: input.requestKey, reason: input.reason.trim(), previous: row.contract.totalAmount, next: preview.total,
      received: preview.received, outstanding: preview.outstanding, credit: preview.credit, invoiceId: row.invoice.id,
      installmentCount: schedule.length,
      installmentChanges,
      previousInvoiceItems,
      updatedInvoiceItems,
    };
    await logAuditEvent("ATELIER_CONTRACT_AMENDED", "studio_contract", contractId, details, auditContext, tx);
    return { idempotent: false, ...preview, invoiceId: row.invoice.id, installmentCount: schedule.length, reason: input.reason.trim() };
  });
}
