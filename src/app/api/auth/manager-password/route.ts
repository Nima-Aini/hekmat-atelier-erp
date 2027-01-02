import { NextResponse, type NextRequest } from "next/server";
import { ApiError } from "@/lib/apiError";
import { changeOwnManagerPassword } from "@/services/employeeAuth";

const headers = { "Cache-Control": "private, no-store" };

async function readChangeRequest(request: Request): Promise<unknown> {
  const origin = request.headers.get("origin");
  let originHost: string | undefined;
  try { if (origin) originHost = new URL(origin).host; } catch { /* Invalid origins are rejected below. */ }
  if (!originHost || originHost !== request.headers.get("host") ||
      request.headers.get("sec-fetch-site") === "cross-site") {
    throw new ApiError(403, "مبدأ درخواست مجاز نیست.");
  }
  if (!request.body || request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    throw new ApiError(400, "ساختار درخواست معتبر نیست.");
  }
  const limit = 24 * 1024;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new ApiError(413, "درخواست بیش از حد بزرگ است.");
      }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "ساختار درخواست معتبر نیست.");
  } finally {
    reader.releaseLock();
  }
}

export async function POST(request: NextRequest) {
  try {
    await changeOwnManagerPassword(request.cookies.get("employee_session")?.value, await readChangeRequest(request));
    const response = NextResponse.json({ success: true }, { headers });
    response.cookies.set("employee_session", "", {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.SECURE_COOKIES !== "false" && process.env.NODE_ENV === "production",
      expires: new Date(0),
      path: "/",
    });
    return response;
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status, headers });
    }
    console.error("account.password_change_failed");
    return NextResponse.json({ success: false, error: "تغییر رمز عبور انجام نشد." }, { status: 500, headers });
  }
}
