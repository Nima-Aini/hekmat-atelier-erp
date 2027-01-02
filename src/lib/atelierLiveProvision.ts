import { request, type IncomingMessage } from "node:http";
import { WORKSPACE_ID } from "./workspaceBinding";

export const LIVE_STATUSES = [
  "REQUESTED", "PROVISIONING", "DATABASE_READY", "MANAGER_READY", "STARTING", "VERIFYING", "ACTIVE", "FAILED", "SUSPENDED",
] as const;
export type LiveStatus = typeof LIVE_STATUSES[number];
const geminiStates = ["not_configured", "unverified", "connected", "authentication_failed", "temporarily_unavailable"] as const;
export type RuntimeGeminiState = (typeof geminiStates)[number] | "runtime_unavailable";

export function runtimeGeminiState(header: string | null): RuntimeGeminiState {
  return geminiStates.find(state => state === header) ?? "runtime_unavailable";
}

export type LiveAtelier = { id: string; label: string; status: LiveStatus; error?: string; desktop?: "preparing"|"review"|"ready"|"off"; approval?: boolean; offlineAllowed?: boolean; offlineReason?: string; gemini?: RuntimeGeminiState };
export const CONTROL_SOCKET = "/run/hekmat-atelier/control.sock";
export const CONTROL_BODY_MAX = 16384;
const CONTROL_REPLY_MAX = 512 * 1024;

export function liveProvisionEnabled(env: Readonly<Record<string, string | undefined>> = process.env) {
  return env.PLATFORM_LIVE_PROVISION === "true" && env.NODE_ENV === "production" && !env.ATELIER_WORKSPACE_ID;
}

export function liveWorkspaceId(id: string) {
  return WORKSPACE_ID.test(id) && id !== "legacy" && id !== "platform" && !id.startsWith("restore-");
}

export async function readControlBody(message: IncomingMessage, limit = CONTROL_BODY_MAX) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of message) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) throw new Error("Oversized control-plane message.");
    chunks.push(bytes);
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) as unknown;
}

export function callLiveProvision(operation: string, value: Record<string, unknown> = {}) {
  const body = JSON.stringify(value);
  return new Promise<{ status: number; data: unknown }>((resolve, reject) => {
    const req = request({
      socketPath: CONTROL_SOCKET, path: "/" + operation, method: "POST", agent: false,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
      signal: AbortSignal.timeout(15000),
    }, res => {
      void readControlBody(res, CONTROL_REPLY_MAX).then(data => resolve({ status: res.statusCode ?? 503, data }), reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}
