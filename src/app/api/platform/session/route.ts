import type { NextRequest } from "next/server";
import { liveProvisionEnabled } from "@/lib/atelierLiveProvision";
import { localProvisionQueueRoot } from "@/lib/atelierProvisionQueue";
import { PLATFORM_COOKIE, PLATFORM_SESSION_SECONDS, PlatformError, issuePlatformSession, rejectCrossOrigin, validPlatformLogin } from "@/lib/platformAccounts";
import { platformBody, platformFailure, platformJson, requirePlatformConfig, requirePlatformSession } from "@/lib/platformHttp";

const login = { begin: 0, attempts: 0 };
const cookieOpts = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", path: "/api/platform" } as const;

export async function POST(req: NextRequest) {
  try {
    const cfg = requirePlatformConfig();
    rejectCrossOrigin(req);
    const { username, password } = await platformBody(req);
    if (typeof username !== "string" || typeof password !== "string") throw new PlatformError(400, "نام کاربری و رمز عبور الزامی است.");
    const now = Date.now();
    if (now - login.begin >= 60_000) { login.begin = now; login.attempts = 0; }
    if (login.attempts >= 5) throw new PlatformError(429, "تعداد تلاش‌های ورود بیش از حد مجاز است.");
    login.attempts++;
    if (!validPlatformLogin(cfg, username, password)) throw new PlatformError(401, "نام کاربری یا رمز عبور نادرست است.");
    login.attempts = 0;
    const res = platformJson({ signedIn: true });
    res.cookies.set(PLATFORM_COOKIE, issuePlatformSession(cfg), { ...cookieOpts, maxAge: PLATFORM_SESSION_SECONDS });
    return res;
  } catch (error) { return platformFailure(error); }
}

export function GET(req: NextRequest) {
  try {
    const cfg = requirePlatformSession(req);
    return platformJson({ workspaces: cfg.workspaces.map(({ id, label, legacy }) => ({ id, label, ...(legacy ? {legacy} : {}) })), localProvisionEnabled: localProvisionQueueRoot() !== null, liveProvisionEnabled: liveProvisionEnabled() });
  } catch (error) { return platformFailure(error); }
}

export function DELETE(req: NextRequest) {
  try {
    requirePlatformConfig();
    rejectCrossOrigin(req);
    const res = platformJson({ signedIn: false });
    res.cookies.set(PLATFORM_COOKIE, "", { ...cookieOpts, maxAge: 0 });
    return res;
  } catch (error) { return platformFailure(error); }
}
