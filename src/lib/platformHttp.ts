import { NextResponse, type NextRequest } from "next/server";
import { PLATFORM_COOKIE, PlatformError, readPlatformConfig, validPlatformSession } from "./platformAccounts";

export const platformJson = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });

export function platformFailure(error: unknown) {
  if (error instanceof PlatformError) return platformJson({ error: error.message }, error.status);
  return platformJson({ error: "عملیات پنل مرکزی انجام نشد." }, 500);
}

export function requirePlatformConfig() {
  const cfg = readPlatformConfig();
  if (!cfg) throw new PlatformError(404, "پنل مرکزی فعال نیست.");
  return cfg;
}

export function requirePlatformSession(req: NextRequest) {
  const cfg = requirePlatformConfig();
  if (!validPlatformSession(cfg, req.cookies.get(PLATFORM_COOKIE)?.value)) throw new PlatformError(401, "ابتدا وارد پنل مرکزی شوید.");
  return cfg;
}

export async function platformBody(req: Request): Promise<Record<string, unknown>> {
  if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json" || !req.body)
    throw new PlatformError(400, "ساختار درخواست معتبر نیست.");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const reader = req.body.getReader();
  let bytes = 0, text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 16_384) {
        await reader.cancel();
        throw new PlatformError(413, "درخواست بیش از حد بزرگ است.");
      }
      text += decoder.decode(value, { stream: true });
    }
    const value: unknown = JSON.parse(text + decoder.decode());
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    throw new Error("Expected an object");
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    throw new PlatformError(400, "ساختار درخواست معتبر نیست.");
  } finally { reader.releaseLock(); }
}
