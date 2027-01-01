import { NextResponse } from "next/server";
import { apiError } from "@/lib/apiError";
import { requireStudioResourceAccess } from "@/services/studio/access";
import { listOfficialContractRevisions } from "@/services/studio/finalWorkflow";

type Args = { params: Promise<{id:string}> };

export async function GET(_: Request, {params}: Args) {
  try {
    const {id} = await params;
    const {actor} = await requireStudioResourceAccess("contract", id, "studio.contract.view");
    return NextResponse.json(await listOfficialContractRevisions(actor, id), {
      headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch (e) {
    return apiError(e, "تاریخچهٔ سند رسمی");
  }
}
