import { NextRequest, NextResponse } from "next/server";
import { ApiError, apiError, pageNumber } from "@/lib/apiError";
import { canAccessPermission, getScopedProjectIds, requirePermission } from "@/services/access";
import { redactContractFinance } from "@/services/studio/financialPrivacy";
import {
  createPendingContract,
  listContracts,
} from "@/services/studio/finalWorkflow";

export async function GET(req: NextRequest) {
  try {
    const actor = await requirePermission("studio.contract.view");
    const params = new URL(req.url).searchParams;
    const value = params.get("status");
    const status =
      value === "approved" ? "active" : value === "pending" ? "pending" : undefined;
    const sort = params.get("sort");
    if (sort !== null && sort !== "date_desc" && sort !== "date_asc" && sort !== "amount_desc") {
      throw new ApiError(400, "مرتب‌سازی قرارداد معتبر نیست.");
    }
    const paginated = params.has("page") || params.has("pageSize") || params.has("search") || sort !== null;
    const page = pageNumber(params.get("page"), 1);
    const pageSize = Math.min(pageNumber(params.get("pageSize"), 100), 200);
    const scoped = await getScopedProjectIds(["studio.contract.view"]);
    const financeSortProjectIds = sort === "amount_desc" ? await getScopedProjectIds(["studio.finance.view"]) : undefined;
    const contracts = paginated
      ? await listContracts(status, scoped, false, {
          search: params.get("search")?.trim() || undefined,
          sort: sort ?? undefined,
          financeSortProjectIds,
          limit: pageSize,
          offset: (page - 1) * pageSize,
        })
      : await listContracts(status, scoped);
    const visible = await Promise.all(contracts.map(async (contract) => await canAccessPermission(actor, "studio.finance.view", contract.project.projectId) ? contract : redactContractFinance(contract)));
    return NextResponse.json({
      success: true,
      contracts: visible,
      ...(paginated ? { page, pageSize, hasMore: Boolean((contracts as typeof contracts & { hasMore?: boolean }).hasMore) } : {}),
    });
  } catch (error) {
    return apiError(error, "دریافت قراردادها");
  }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requirePermission("studio.contract.create");
    const body = await req.json();
    if (Number(body.paidAmount || body.depositAmount || 0) > 0) await requirePermission("studio.finance.create_receipt");
    const contract = await createPendingContract(actor, {
      ...body,
      idempotencyKey: req.headers.get("idempotency-key") || body.idempotencyKey,
    });
    if (await canAccessPermission(actor, "studio.finance.view", contract.project.projectId)) {
      return NextResponse.json({ success: true, contract }, { status: 201 });
    }
    const { creditLimit: _creditLimit, paymentTermsDays: _paymentTermsDays, ...customerDetails } = contract.customerDetails;
    return NextResponse.json({ success: true, contract: { ...redactContractFinance(contract), customerDetails } }, { status: 201 });
  } catch (error) {
    return apiError(error, "ثبت قرارداد جدید");
  }
}
