import { readOfficialTemplate } from "@/services/studio/officialTemplate";
import { NextResponse } from "next/server";
import { ApiError, apiError } from "@/lib/apiError";
import { renderOfficialContract } from "@/lib/officialContractPrint";
import { requirePermission } from "@/services/access";
import { requireStudioResourceAccess } from "@/services/studio/access";
import { changeOfficialContractSerial, correctOfficialPresentation, getContractById, issueApprovedOfficialContract } from "@/services/studio/finalWorkflow";

type Args = { params: Promise<{id:string}> };
export async function GET(_: Request, {params}: Args) {
  try {
    const {id} = await params;
    const {owner} = await requireStudioResourceAccess("contract", id, "studio.contract.view");
    await requirePermission("studio.finance.view", owner.coreProjectId ?? undefined);
    const contract = await getContractById(id);
    if (contract.status !== "signed" || !contract.officialSerial || !contract.officialSnapshot)
      throw new ApiError(409,"نسخهٔ رسمی فقط برای قرارداد تأییدشدهٔ دارای شماره قابل چاپ است.");
    const [one,two] = await readOfficialTemplate(undefined, contract.officialSnapshot.templateVersion);
    const html = renderOfficialContract(contract.officialSnapshot,contract.officialSerial,[one.toString("base64"),two.toString("base64")],id);
    return new Response(html,{headers:{
      "Content-Type":"text/html; charset=utf-8", "Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff",
      "Referrer-Policy":"no-referrer",
      "Content-Security-Policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    }});
  } catch(e) { return apiError(e,"چاپ قرارداد رسمی"); }
}

export async function PUT(req: Request, {params}: Args) {
  try {
    const {id} = await params;
    const {actor} = await requireStudioResourceAccess("contract",id,"studio.contract.edit");
    await requirePermission("admin.settings");
    const body = await req.json();
    return NextResponse.json({success:true,...await changeOfficialContractSerial(actor,id,body.serial,body.reason)});
  } catch(e) { return apiError(e,"اصلاح شمارهٔ رسمی قرارداد"); }
}

export async function POST(_: Request, {params}: Args) {
  try {
    const {id} = await params;
    const {actor, owner} = await requireStudioResourceAccess("contract", id, "studio.contract.edit");
    await requirePermission("admin.settings");
    await requirePermission("studio.finance.view", owner.coreProjectId ?? undefined);
    return NextResponse.json({success:true, ...await issueApprovedOfficialContract(actor,id)});
  } catch(e) { return apiError(e,"صدور قرارداد رسمی"); }
}

export async function PATCH(req: Request, {params}: Args) {
  try {
    const {id} = await params;
    const {actor, owner} = await requireStudioResourceAccess("contract", id, "studio.contract.edit");
    await requirePermission("admin.settings");
    await requirePermission("studio.finance.view", owner.coreProjectId ?? undefined);
    const result = await correctOfficialPresentation(actor, id, await req.json());
    return NextResponse.json({success:true, ...result});
  } catch(e) { return apiError(e,"اصلاح نسخهٔ رسمی"); }
}
