import { NextResponse } from "next/server";
import { apiError, pageNumber } from "@/lib/apiError";
import { requireStudioResourceAccess } from "@/services/studio/access";
import { applyContractAmendment, listContractAmendments, previewAmendmentAmounts } from "@/services/studio/contractAmendment";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { actor } = await requireStudioResourceAccess("contract", id, "studio.contract.view");
    const page = pageNumber(new URL(request.url).searchParams.get("page"), 1);
    return NextResponse.json({ success: true, ...await listContractAmendments(actor, id, page) }, {
      headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch (error) {
    return apiError(error, "سوابق اصلاح قرارداد");
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { actor } = await requireStudioResourceAccess("contract", id, "studio.contract.manage");
    const body = await request.json();
    if (body?.action === "preview") {
      return NextResponse.json({ success: true, preview: await previewAmendmentAmounts(actor, id, body.proposal) });
    }
    if (body?.action === "apply") {
      const snapshot = body.input?.confirmationSnapshot;
      if (body.confirmed !== true || typeof snapshot !== "string" || !/^[a-f0-9]{64}$/.test(snapshot)) {
        return NextResponse.json({ success: false, error: "پیش‌نمایش و تأیید اصلاحیه الزامی است." }, { status: 422 });
      }
      return NextResponse.json({ success: true, result: await applyContractAmendment(actor, id, body.input) });
    }
    return NextResponse.json({ success: false, error: "عملیات اصلاحیه معتبر نیست." }, { status: 400 });
  } catch (error) {
    return apiError(error, "اصلاح قرارداد تأییدشده");
  }
}
