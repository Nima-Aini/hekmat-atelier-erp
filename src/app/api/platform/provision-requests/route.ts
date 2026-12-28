import type { NextRequest } from "next/server";
import { liveProvisionEnabled } from "@/lib/atelierLiveProvision";
import { livePlatformResponse } from "@/lib/platformLiveHttp";
import { enqueueLocalProvision, listLocalProvisionQueue, localProvisionQueueRoot, parseQueuedAtelier } from "@/lib/atelierProvisionQueue";
import { PlatformError, rejectCrossOrigin } from "@/lib/platformAccounts";
import { platformBody, platformFailure, platformJson, requirePlatformSession } from "@/lib/platformHttp";

function queueRoot() {
  const root = localProvisionQueueRoot();
  if (!root) throw new PlatformError(404, "ساخت آتلیه در این محیط فعال نیست.");
  return root;
}

export async function GET(req: NextRequest) {
  try {
    requirePlatformSession(req);
    if (liveProvisionEnabled()) return await livePlatformResponse("list");
    return platformJson({ requests: await listLocalProvisionQueue(queueRoot()) });
  } catch (error) { return platformFailure(error); }
}

export async function POST(req: NextRequest) {
  try {
    const cfg = requirePlatformSession(req);
    rejectCrossOrigin(req);
    const value = await platformBody(req);
    if (liveProvisionEnabled()) return await livePlatformResponse("create", value);
    const root = queueRoot();
    let atelier;
    try { atelier = parseQueuedAtelier(value); }
    catch { throw new PlatformError(400, "نام آتلیه یا شناسهٔ لاتین نامعتبر است."); }
    if (cfg.workspaces.some(x => x.id === atelier.id)) throw new PlatformError(409, "این آتلیه از قبل ثبت شده است.");
    try { await enqueueLocalProvision(root, atelier); }
    catch (error) {
      if (typeof error === "object" && error && "code" in error && error.code === "EEXIST")
        throw new PlatformError(409, "درخواست تکراری است یا ثبت دیگری در جریان است.");
      throw new PlatformError(503, "درخواست ساخت به صف اضافه نشد.");
    }
    return platformJson({ request: { ...atelier, status: "pending" } }, 202);
  } catch (error) { return platformFailure(error); }
}

export async function PATCH(req: NextRequest) {
  try {
    requirePlatformSession(req);
    rejectCrossOrigin(req);
    const { id, action, cert } = await platformBody(req);
    if (liveProvisionEnabled() && typeof id === "string" && action === "offline")
      return await livePlatformResponse("offline", {id, cert});
    if (!liveProvisionEnabled() || typeof id !== "string" ||
      (action !== "activate" && action !== "suspend" && action !== "retry" && action !== "audit" && action !== "offline-enable" && action !== "offline-disable")) {
      throw new PlatformError(400, "عملیات راه‌اندازی معتبر نیست.");
    }
    return await livePlatformResponse(action, { id });
  } catch (error) { return platformFailure(error); }
}
