import { WORKSPACE_ID } from "@/lib/workspaceBinding";

export const dynamic = "force-dynamic";

// The local gateway preflights this route before forwarding tenant requests.
// It exposes only the identity already bound by the runtime migration guard.
export function GET() {
  const id = process.env.ATELIER_WORKSPACE_ID?.trim() || "";
  const headers = { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8",
    "X-Hekmat-Desktop": process.env.HEKMAT_OFFLINE_MANAGERS==="true" && process.env.HEKMAT_OFFLINE_ENABLED==="true" && process.env.HEKMAT_SHA_0 ? "ready":"off" };
  return WORKSPACE_ID.test(id)
    ? new Response(id, { headers })
    : new Response(null, { status: 404, headers });
}
