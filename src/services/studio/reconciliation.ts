import { ApiError } from "@/lib/apiError";
import { db } from "@/db";
import { atelierExpenseSources, personnelSalaryRecords, rentalEquipment, studioContracts, studioProjectExpenses, studioProjectPayments, studioProjects } from "@/db/schema";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";

export interface ReconciliationRow {
  recordType: string;
  studioRecordId: string;
  project: string;
  amount: number;
  date: Date | null;
  currentLinkage: string;
  recommendedAction: string;
}

export async function getStudioReconciliationReport(allowedCoreProjectIds: string[] | null = null) {
  const [projectRows, contracts, payments, expenses, salaries, rentals, expenseSources] = await Promise.all([
    db.select().from(studioProjects),
    db.select().from(studioContracts).where(isNull(studioContracts.invoiceId)),
    db.select().from(studioProjectPayments).where(isNull(studioProjectPayments.paymentId)),
    db.select().from(studioProjectExpenses).where(isNull(studioProjectExpenses.expenseId)),
    db.select().from(personnelSalaryRecords).where(and(eq(personnelSalaryRecords.paymentStatus, "paid"), isNull(personnelSalaryRecords.paymentId))),
    db.select().from(rentalEquipment).where(and(isNotNull(rentalEquipment.studioProjectId), isNull(rentalEquipment.expenseId))),
    db.select().from(atelierExpenseSources),
  ]);
  const projectMap = new Map(projectRows.map((p) => [p.id, p]));
  const allowed = (studioProjectId: string | null) => {
    if (allowedCoreProjectIds === null) return true;
    if (!studioProjectId) return false;
    const coreId = projectMap.get(studioProjectId)?.projectId;
    return Boolean(coreId && allowedCoreProjectIds.includes(coreId));
  };
  const rows: ReconciliationRow[] = [];
  const linkedSources = new Set(expenseSources.map((row) => `${row.sourceType}:${row.sourceId}`));
  for (const project of projectRows) if (!project.projectId && allowedCoreProjectIds === null) rows.push({ recordType: "studio_project", studioRecordId: project.id, project: project.title, amount: Number(project.totalContractValue), date: project.createdAt, currentLinkage: "core project: none", recommendedAction: "Review and manually attach or create the correct ERP project; do not post history automatically." });
  for (const row of contracts) if (!row.invoiceId && allowed(row.studioProjectId)) rows.push({ recordType: "studio_contract", studioRecordId: row.id, project: projectMap.get(row.studioProjectId)?.title || row.studioProjectId, amount: Number(row.totalAmount), date: row.contractDate, currentLinkage: "invoice: none", recommendedAction: "Review contract and issue/link an ERP invoice manually." });
  for (const row of payments) if (!row.paymentId && allowed(row.studioProjectId)) rows.push({ recordType: "studio_payment", studioRecordId: row.id, project: projectMap.get(row.studioProjectId)?.title || row.studioProjectId, amount: Number(row.amount), date: row.paidAt, currentLinkage: "payment: none", recommendedAction: "Verify bank evidence and manually reconcile to an ERP payment." });
  for (const row of expenses) if (!row.expenseId && allowed(row.studioProjectId)) rows.push({ recordType: "studio_expense", studioRecordId: row.id, project: projectMap.get(row.studioProjectId)?.title || row.studioProjectId, amount: Number(row.amount), date: row.paidAt, currentLinkage: "expense: none", recommendedAction: "Verify receipt/account and manually reconcile to an ERP expense." });
  for (const row of salaries) if (row.paymentStatus === "paid" && !row.paymentId && allowed(row.studioProjectId)) rows.push({ recordType: "studio_wage", studioRecordId: row.id, project: row.studioProjectId ? projectMap.get(row.studioProjectId)?.title || row.studioProjectId : "عمومی", amount: Number(row.totalCalculated), date: row.settlementDate || row.createdAt, currentLinkage: "payment: none", recommendedAction: "Verify settlement evidence before manually creating/linking payroll payment." });
  for (const row of rentals) if (row.studioProjectId && !row.expenseId && !linkedSources.has(`rental:${row.id}`) && allowed(row.studioProjectId)) rows.push({ recordType: "studio_rental", studioRecordId: row.id, project: projectMap.get(row.studioProjectId)?.title || row.studioProjectId, amount: Number(row.rentalCost), date: row.pickupDate, currentLinkage: "expense: none", recommendedAction: "Verify supplier/account and manually reconcile to an ERP expense." });
  const counts = rows.reduce<Record<string, number>>((acc, row) => { acc[row.recordType] = (acc[row.recordType] || 0) + 1; return acc; }, {});
  return { mode: "dry-run" as const, readOnly: true, counts, total: rows.length, rows };
}


// Match only durable conversion keys and recorded links. Names and phone numbers are ambiguous.
export async function reservationConversionIssues(actor: import("@/services/access").EmployeeContext) {
  if (!actor.permissions.has("*")) throw new ApiError(403, "دسترسی بررسی تبدیل رزرو وجود ندارد.");
  const result = await db.execute<{
    reservation_id: string; visit_id: string | null; invoice_id: string | null;
    reservation_present: boolean; events: number; link_mismatch: boolean;
  }>(sql`
    WITH events AS (
      SELECT entity_id::text AS rid, count(*)::int AS n, min(details->>'dailyVisitId') AS linked
      FROM audit_logs WHERE entity_type='studio_reservation'
        AND action='RESERVATION_CONVERTED_TO_DAILY_VISIT' AND entity_id IS NOT NULL GROUP BY entity_id
    ), visits AS (
      SELECT split_part(idempotency_key, ':', 2) AS rid, id, invoice_id
      FROM studio_daily_visits WHERE idempotency_key LIKE 'reservation-conversion:%'
    ), docs AS (
      SELECT split_part(request_key, ':', 3) AS rid, id FROM invoices
      WHERE request_key LIKE 'atelier-daily_visit:reservation-conversion:%' AND starts_with(request_key, 'atelier-daily_visit:reservation-conversion:')
    )
    SELECT CASE WHEN rid ~ '^[0-9a-fA-F-]{36}, v.id AS visit_id, d.id AS invoice_id,
      r.id IS NOT NULL AS reservation_present, coalesce(e.n,0) AS events,
      (e.linked IS DISTINCT FROM v.id::text OR v.invoice_id IS DISTINCT FROM d.id) AS link_mismatch
    FROM events e FULL JOIN visits v USING (rid) FULL JOIN docs d USING (rid)
    LEFT JOIN studio_reservations r ON r.id::text = rid
    WHERE r.id IS NOT NULL OR e.n IS DISTINCT FROM 1 OR v.id IS NULL OR d.id IS NULL
      OR e.linked IS DISTINCT FROM v.id::text OR v.invoice_id IS DISTINCT FROM d.id
    ORDER BY rid
  `);
  return result.rows;
}
 THEN rid ELSE 'invalid' END AS reservation_id, v.id AS visit_id, d.id AS invoice_id,
      r.id IS NOT NULL AS reservation_present, coalesce(e.n,0) AS events,
      (e.linked IS DISTINCT FROM v.id::text OR v.invoice_id IS DISTINCT FROM d.id) AS link_mismatch
    FROM events e FULL JOIN visits v USING (rid) FULL JOIN docs d USING (rid)
    LEFT JOIN studio_reservations r ON r.id::text = rid
    WHERE r.id IS NOT NULL OR e.n IS DISTINCT FROM 1 OR v.id IS NULL OR d.id IS NULL
      OR e.linked IS DISTINCT FROM v.id::text OR v.invoice_id IS DISTINCT FROM d.id
    ORDER BY rid
  `);
  return result.rows;
}
