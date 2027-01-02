import { ApiError } from "@/lib/apiError";
import {
  makeExport,
  parseExport,
  exportOptions,
} from "@/services/offlineExport";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};
function failure(error: unknown) {
  return Response.json(
    {
      message:
        error instanceof ApiError
          ? error.message
          : "خروجی آماده نشد. تنظیمات یا بایگانی را بررسی کنید.",
    },
    { headers, status: error instanceof ApiError ? error.status : 503 },
  );
}
export async function GET() {
  try {
    return Response.json(await exportOptions(), { headers });
  } catch (e) {
    return failure(e);
  }
}
export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (
      !origin ||
      new URL(origin).host !== request.headers.get("host") ||
      request.headers.get("sec-fetch-site") === "cross-site" ||
      request.headers.get("content-type")?.split(";")[0] !== "application/json"
    )
      throw new ApiError(403, "درخواست باید از صفحهٔ خروجی سایت ارسال شود.");
    const reader = request.body?.getReader();
    if (!reader) throw new ApiError(400, "درخواست خالی است.");
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if ((total += part.value.byteLength) > 4096) {
        await reader.cancel();
        throw new ApiError(413, "درخواست بیش از حد بزرگ است.");
      }
      chunks.push(part.value);
    }
    const { result, id, time, coverage } = await makeExport(
      parseExport(JSON.parse(Buffer.concat(chunks).toString("utf8"))),
    );
    return new Response(new Uint8Array(result), {
      headers: {
        ...headers,
        "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="' + id + '.hekmat"',
        "X-Exported-At": time,
        ...(coverage ? { "X-Official-Document-Coverage": JSON.stringify(coverage) } : {}),
      },
    });
  } catch (e) {
    return failure(e);
  }
}
