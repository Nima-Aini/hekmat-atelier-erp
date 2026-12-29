import { NextResponse } from "next/server";
import { apiError } from "@/lib/apiError";
import { getScopedProjectIds, requirePermission } from "@/services/access";
import { getStudioReconciliationReport, reservationConversionIssues } from "@/services/studio/reconciliation";

export async function GET() {
  try {
    const actor = await requirePermission("studio.finance.view");
    const report = await getStudioReconciliationReport(await getScopedProjectIds());
    const conversionIssues = actor.permissions.has("*") ? await reservationConversionIssues(actor) : undefined;
    return NextResponse.json({ success: true, report, conversionIssues }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return apiError(error, "گزارش تطبیق مالی آتلیه"); }
}
