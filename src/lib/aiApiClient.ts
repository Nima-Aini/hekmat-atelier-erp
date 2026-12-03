import type { AIConfirmation, AIConfirmationStatus } from "./aiActionContract";

import type { BusinessResult } from "./aiBusinessContract";

type ProviderStatus = { configured: boolean; automatic: boolean; lastModel: string | null; lastSuccess: string | null };
export type DraftView = { id: string; revision: string; summary: {label:string;value:string}[]; missing: string | null; label: string; reply: string; choices?: { id: string; label: string; hint: string; kind?: "time" | "catalog" | "contractType" }[] };
type AIResponses = {
  draft_catalog: { draft?: DraftView; reply: string; business: BusinessResult };
  draft_types: { draft?: DraftView; reply: string; business: BusinessResult };
  draft_new_customer: { draft?: DraftView; reply: string };
  draft_edit: { draft?: DraftView | null; reply: string; confirmation?: AIConfirmation };
  draft_choice: { draft?: DraftView | null; reply: string; confirmation?: AIConfirmation };
  draft_status: { draft: DraftView | null };
  draft_cancel: {draft?: DraftView|null};
  draft_suspend: Record<string, never>;
  draft_resume: { draft: DraftView | null };
  chat: { reply: string; modelUsed?: string; confirmation?: AIConfirmation; draft?: DraftView | null; business?: BusinessResult; resumeChoices?: {id:string;label:string}[] };
  analysis: { result: { answer: string; facts: string[]; recommendations: string[]; business?: BusinessResult } };
  business_page: { business: BusinessResult };
  execute_action: { draft?: DraftView|null; outcome: { verified: true; label: string; summary?: string } };
  cancel_action: {draft?: DraftView|null};
  operation_status: { draft?: DraftView|null; status: AIConfirmationStatus };
  provider_status: { provider: ProviderStatus };
  test_provider: { provider: ProviderStatus };
};
type AIAction = keyof AIResponses;
const statuses = ["pending", "expired", "processing", "cancelled", "failed", "verified", "unverified"];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const object = (value: unknown) => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : null;
const strings = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === "string");

function validResponse(action: AIAction, data: Record<string, unknown>) {
  switch (action) {
    case "draft_resume":
    case "draft_status": return data.draft === null || typeof object(data.draft)?.reply === "string";
    case "draft_suspend":
    case "draft_cancel": return data.success === true;
    case "business_page": return typeof object(data.business)?.reply === "string";
    case "draft_catalog":
    case "draft_types":
    case "draft_new_customer":
    case "draft_edit":
    case "draft_choice":
    case "chat": {
      const preview = object(data.confirmation);
      return typeof data.reply === "string" && (data.modelUsed === undefined || typeof data.modelUsed === "string") &&
        (data.confirmation == null || (preview && typeof preview.confirmationId === "string" &&
          uuid.test(preview.confirmationId) && typeof preview.label === "string" && typeof preview.consequences === "string" &&
          (preview.comparison == null || (Array.isArray(preview.comparison) && preview.comparison.every(row => typeof object(row)?.field === "string"))) &&
          object(preview.parameters) !== null));
    }
    case "analysis": {
      const result = object(data.result);
      return typeof result?.answer === "string" && strings(result.facts) && strings(result.recommendations);
    }
    case "operation_status":
      return typeof data.status === "string" && statuses.includes(data.status);
    case "execute_action": {
      const outcome = object(data.outcome);
      return outcome?.verified === true && typeof outcome.label === "string";
    }
    case "provider_status":
    case "test_provider": {
      const provider = object(data.provider);
      return typeof provider?.configured === "boolean" && typeof provider.automatic === "boolean" &&
        (provider.lastModel === null || typeof provider.lastModel === "string") &&
        (provider.lastSuccess === null || typeof provider.lastSuccess === "string");
    }
    case "cancel_action":
      return typeof data.requestId === "string";
  }
}

export class AIRequestError extends Error {
  constructor(message: string, readonly uncertain = false, readonly code?: string, readonly requestId?: string) {
    super(message);
  }
}

export async function requestAI<A extends AIAction>(payload: { action: A } & Record<string, unknown>): Promise<AIResponses[A]> {
  let response: Response;
  try {
    response = await fetch("/api/ai", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload), redirect: "manual", signal: AbortSignal.timeout(45_000),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") throw new AIRequestError("مهلت دریافت پاسخ از سامانه پایان یافت. وضعیت پیش‌نویس یا پیشنهاد را بررسی کنید.", true,"AI_CLIENT_TIMEOUT");
    throw new AIRequestError("ارتباط مرورگر با سامانه قطع شد. دوباره تلاش کنید.", true,"AI_NETWORK_INTERRUPTED");
  }
  if (response.type === "opaqueredirect" || response.status === 401 || (response.status >= 300 && response.status < 400)) {
    throw new AIRequestError("نشست شما پایان یافته است. دوباره وارد حساب کاربری شوید.", true);
  }
  if (response.status === 403) throw new AIRequestError("دسترسی به دستیار فقط برای مدیر مجاز است.");
  const requestId=response.headers.get("X-AI-Request-Id") ?? undefined;
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const data = type === "application/json" ? object(await response.json().catch(() => null)) : null;
  if (!data || typeof data !== "object" || typeof data.success !== "boolean") {
    if (response.status === 502 || response.status === 503 || response.status === 504) {
      throw new AIRequestError("سامانه موقتاً در دسترس نیست. ارتباط از مسیر پراکسی کامل نشد.", true,"AI_PROXY_ERROR",requestId);
    }
    throw new AIRequestError("پاسخ قابل خواندن از سامانه دریافت نشد. دوباره تلاش کنید.", true);
  }
  if (!response.ok || !data.success) {
    const code = typeof data.code === "string" ? data.code : undefined;
    const safe = typeof data.error === "string" && response.headers.has("X-AI-Request-Id");
    throw new AIRequestError(safe && typeof data.error === "string" ? data.error : "درخواست دستیار انجام نشد. دوباره تلاش کنید.", response.status >= 500, code, requestId);
  }
  if (!validResponse(payload.action, data)) throw new AIRequestError("پاسخ قابل خواندن از سامانه دریافت نشد. دوباره تلاش کنید.", true);
  return data as unknown as AIResponses[A];
}
