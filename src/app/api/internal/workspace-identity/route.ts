import { WORKSPACE_ID } from "@/lib/workspaceBinding";

export const dynamic = "force-dynamic";

// The local gateway preflights this route before forwarding tenant requests.
// It exposes only the identity already bound by the runtime migration guard.
export async function GET(request: Request) {
  const id = process.env.ATELIER_WORKSPACE_ID?.trim() || "";
  const headers = { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8",
    "X-Hekmat-Desktop": process.env.HEKMAT_OFFLINE_MANAGERS==="true" && process.env.HEKMAT_OFFLINE_ENABLED==="true" && process.env.HEKMAT_SHA_0 ? "ready":"off" };
  if (!WORKSPACE_ID.test(id)) return new Response(null, { status: 404, headers });
  if (request.headers.get("x-hekmat-health") === "gemini") {
    const { geminiStatus } = await import("@/services/geminiRuntime");
    return new Response(id, { headers: { ...headers, "X-Hekmat-Gemini": geminiStatus().connection } });
  }
  return new Response(id, { headers });
}
