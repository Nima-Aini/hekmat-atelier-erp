import type { NextRequest } from "next/server";
import { liveProvisionEnabled } from "@/lib/atelierLiveProvision";
import { livePlatformResponse } from "@/lib/platformLiveHttp";
import { PLATFORM_ID, PlatformError, parseAccountPatch, parseInitialAdmin, rejectCrossOrigin } from "@/lib/platformAccounts";
import { platformBody, platformFailure, platformJson, requirePlatformSession } from "@/lib/platformHttp";
import { editWorkspaceAccount, initializeWorkspaceAdmin, listWorkspaceAccounts } from "@/services/platformWorkspaceAccounts";

function workspace(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("atelier");
  if (!id || !PLATFORM_ID.test(id)) throw new PlatformError(400, "شناسهٔ آتلیه نامعتبر است.");
  return id;
}

export async function GET(req: NextRequest) {
  try {
    const cfg = requirePlatformSession(req);
    const id = workspace(req);
    if (id !== "legacy" && liveProvisionEnabled()) return await livePlatformResponse("accounts", { id });
    return platformJson(await listWorkspaceAccounts(cfg, id));
  } catch (error) { return platformFailure(error); }
}

export async function POST(req: NextRequest) {
  try {
    const cfg = requirePlatformSession(req);
    rejectCrossOrigin(req);
    const id = workspace(req);
    const input = parseInitialAdmin(await platformBody(req));
    if (id !== "legacy" && liveProvisionEnabled()) return await livePlatformResponse("manager", { id, input });
    return platformJson({ account: await initializeWorkspaceAdmin(cfg, id, input) }, 201);
  } catch (error) { return platformFailure(error); }
}

export async function PATCH(req: NextRequest) {
  try {
    const cfg = requirePlatformSession(req);
    rejectCrossOrigin(req);
    const id = workspace(req);
    const accountId = req.nextUrl.searchParams.get("account");
    if (!accountId) throw new PlatformError(400, "شناسهٔ حساب الزامی است.");
    const patch = parseAccountPatch(await platformBody(req));
    if (id !== "legacy" && liveProvisionEnabled()) return await livePlatformResponse("account-edit", { id, account: accountId, patch });
    return platformJson({ account: await editWorkspaceAccount(cfg, id, accountId, patch) });
  } catch (error) { return platformFailure(error); }
}
