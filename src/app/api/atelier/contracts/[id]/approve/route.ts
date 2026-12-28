import { NextResponse } from "next/server";
import { apiError } from "@/lib/apiError";
import { approveContract } from "@/services/studio/finalWorkflow";
import { canAccessPermission } from "@/services/access";
import { redactContractFinance } from "@/services/studio/financialPrivacy";
import { requireStudioResourceAccess } from "@/services/studio/access";

export async function POST(
  _: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const { actor, owner } = await requireStudioResourceAccess(
      "contract",
      id,
      "studio.contract.approve",
    );
    const contract = await approveContract(actor, id);
    if (await canAccessPermission(actor, "studio.finance.view", owner.coreProjectId)) {
      return NextResponse.json({ success: true, contract });
    }
    const { creditLimit: _creditLimit, paymentTermsDays: _paymentTermsDays, ...customerDetails } = contract.customerDetails;
    return NextResponse.json({ success: true, contract: { ...redactContractFinance(contract), customerDetails } });
  } catch (error) {
    return apiError(error, "تأیید قرارداد");
  }
}
