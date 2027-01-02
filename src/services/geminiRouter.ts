import { createHash } from "node:crypto";
import { GoogleGenAI } from "@google/genai";
import { ApiError } from "@/lib/apiError";
import { AIProposalValidationError } from "./aiProposalSchema";

const origin = "https://generativelanguage.googleapis.com";
type Model = { name: string; input: number; output: number };
type Health = { failures: number; until: number; latency?: number; success?: number; failedAt?: number; reason?: string; status?: number };
type DiscoveryFailure = { status: number; reason: string; at: string };
type Catalog = { models: Model[]; expires: number; refreshed?: Promise<Model[]>; health: Map<string, Health>; discoveryFailure?: DiscoveryFailure };
const providerErrorLimit = 8192;
const catalogs = new Map<string, Catalog>();
const transient = new Set([408, 429, 500, 502, 503, 504]);
function reportsInvalidKey(text: string) {
  if (text.length > providerErrorLimit) return false;
  try {
    const report = JSON.parse(text) as { error?: { details?: unknown } } | null;
    const details = report?.error?.details;
    return Array.isArray(details) && details.some(detail => detail?.["@type"] === "type.googleapis.com/google.rpc.ErrorInfo" &&
      detail.domain === "googleapis.com" && detail.reason === "API_KEY_INVALID");
  } catch {
    return false;
  }
}

async function discoveryInvalidKey(response: Response) {
  if (response.status !== 400 || !response.body) return false;
  const reader = response.body.getReader();
  const buffer = Buffer.alloc(providerErrorLimit);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return reportsInvalidKey(buffer.toString("utf8", 0, length));
      if (length + value.length > providerErrorLimit) return false;
      buffer.set(value, length);
      length += value.length;
    }
  } catch {
    return false;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function providerFailure(error: unknown) {
  const raw = error && typeof error === "object" && "status" in error ? error.status : undefined;
  const status = typeof raw === "number" ? raw : 0;
  const headers = error && typeof error === "object" && "headers" in error ? error.headers : undefined;
  const retryAfter = headers instanceof Headers ? headers.get("retry-after") : null;
  const retryMs = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000
    : retryAfter ? Math.max(0, Date.parse(retryAfter) - Date.now()) : 0;
  const message = error instanceof Error ? error.message : "";
  const access = status === 401 || status === 403 || (status === 400 &&
    ((error && typeof error === "object" && "invalidKey" in error && error.invalidKey === true) || reportsInvalidKey(message)));
  const globalQuota = status === 429 && /billing|project.*quota|quota.*project|limit: 0/i.test(message);
  const unsupported = status === 400 && /model.{0,60}does not support|not supported.{0,45}model|json mode is not enabled/i.test(message);
  return { status, retryMs: Number.isFinite(retryMs) ? retryMs : 0, globalQuota, recoverable: !access && !globalQuota && (transient.has(status) || status === 404 || !status || unsupported),
    reason: globalQuota ? "global_quota" : !status && /abort|timed? ?out/i.test(message) ? "timeout" : access ? "access" : status === 429 ? "quota" : unsupported ? "capability" : status === 404 ? "model_missing" : !status ? "transport" : "provider" };
}

export function eligibleModels(rows: unknown[], allowPremium = false): Model[] {
  return rows.flatMap(row => {
    if (!row || typeof row !== "object") return [];
    const { name, supportedGenerationMethods, inputTokenLimit, outputTokenLimit } = row as Record<string, unknown>;
    if (typeof name !== "string" || !Array.isArray(supportedGenerationMethods) || !supportedGenerationMethods.includes("generateContent")) return [];
    const id = name.replace(/^models\//, "");
    if (!/^gemini-[a-z0-9.-]+$/.test(id) || /embedding|audio|tts|image|video|live|robot|vision|deprecated|retired|deep-research|computer-use/i.test(id)) return [];
    if (!/flash/.test(id) && !(allowPremium && /pro/.test(id))) return [];
    return [{ name: id, input: typeof inputTokenLimit === "number" ? inputTokenLimit : 32_768, output: typeof outputTokenLimit === "number" ? outputTokenLimit : 4096 }];
  });
}

async function discover(endpoint: string, key: string) {
  let page: string | undefined;
  const models = new Map<string, Model>();
  const seen = new Set<string>();
  const signal = AbortSignal.timeout(4500);
  do {
    const url = new URL("/v1beta/models", endpoint);
    url.searchParams.set("pageSize", "100");
    if (page) url.searchParams.set("pageToken", page);
    const response = await fetch(url, { headers: { "x-goog-api-key": key }, signal, cache: "no-store", redirect: "error" });
    if (!response.ok) {
      const invalidKey = await discoveryInvalidKey(response);
      throw Object.assign(new Error("model discovery rejected"), { status: response.status, invalidKey });
    }
    const body = await response.json();
    if (!Array.isArray(body.models) || (body.nextPageToken != null && typeof body.nextPageToken !== "string")) throw new Error("invalid model catalog");
    for (const model of eligibleModels(body.models, process.env.GEMINI_ALLOW_PREMIUM === "true")) models.set(model.name, model);
    page = body.nextPageToken;
    if (page && seen.has(page)) throw new Error("invalid model pagination");
    if (page) seen.add(page);
  } while (page && seen.size < 8);
  return [...models.values()];
}

export type GeminiRequest = { deadline: number; remaining: number; signal?: AbortSignal; requestId?: string };
export const geminiRequest = (signal?: AbortSignal, requestId?: string): GeminiRequest => ({ deadline: Date.now()+38_000, remaining: 7, signal, requestId });
export class GeminiRouter {
  private readonly catalog: Catalog;
  private readonly ai: GoogleGenAI;
  constructor(private readonly key: string, private readonly endpoint = origin) {
    const id = createHash("sha256").update(endpoint).update(key).digest("hex");
    this.catalog = catalogs.get(id) ?? { models: [], expires: 0, health: new Map() };
    catalogs.set(id, this.catalog);
    this.ai = new GoogleGenAI({ apiKey: key, httpOptions: { baseUrl: endpoint, retryOptions: { attempts: 1 } } });
  }

  private async models() {
    const cache = this.catalog;
    if (cache.expires > Date.now()) return cache.models;
    cache.refreshed ??= discover(this.endpoint, this.key).then(models => {
      cache.models = models;
      cache.discoveryFailure = undefined;
      cache.expires = Date.now()+300_000;
      return models;
    }).catch(error => {
      const failure = providerFailure(error);
      cache.discoveryFailure = { status: failure.status, reason: failure.reason, at: new Date().toISOString() };
      console.warn("ai.catalog_unavailable", { status: failure.status, reason: failure.reason, cached: Boolean(cache.models.length) });
      if (failure.recoverable && cache.models.length) {
        cache.expires = Date.now()+20_000;
        return cache.models;
      }
      throw new ApiError(503, "دستیار موقتاً در دسترس نیست. کمی بعد دوباره تلاش کنید.", failure.reason === "access" ? "AI_PROVIDER_ACCESS" : "AI_MODEL_DISCOVERY_UNAVAILABLE");
    }).finally(() => { cache.refreshed = undefined; });
    return cache.refreshed;
  }

  status() {
    const latest = [...this.catalog.health.entries()].filter(([, h]) => h.success).sort((a,b)=>(b[1].success ?? 0)-(a[1].success ?? 0))[0];
    const failed = [...this.catalog.health.entries()].filter(([, h]) => h.failedAt).sort((a,b)=>(b[1].failedAt ?? 0)-(a[1].failedAt ?? 0))[0];
    const lastSuccess = latest?.[1].success ? new Date(latest[1].success).toISOString() : null;
    const lastDiscoveryFailure = this.catalog.discoveryFailure ?? null;
    const lastFailure = failed ? { model: failed[0], reason: failed[1].reason ?? "provider", status: failed[1].status ?? 0, at: new Date(failed[1].failedAt!).toISOString() } : null;
    const recentFailure = lastFailure && (!lastDiscoveryFailure || lastFailure.at >= lastDiscoveryFailure.at)
      ? lastFailure : lastDiscoveryFailure;
    let connection: "connected" | "unverified" | "authentication_failed" | "temporarily_unavailable" = lastSuccess ? "connected" : "unverified";
    if (recentFailure && (!lastSuccess || recentFailure.at >= lastSuccess)) {
      connection = recentFailure.reason === "access" ? "authentication_failed" : "temporarily_unavailable";
    }
    return { automatic: true, lastModel: latest?.[0] ?? null, lastSuccess, lastDiscoveryFailure, lastFailure, connection };
  }

  async generate<T>(request: GeminiRequest, prompt: string, instructions: string, parse: (value: string) => T, schema?: Record<string, unknown>, stage = "answer") {
    if (request.signal?.aborted || Date.now() >= request.deadline || request.remaining < 1) throw new ApiError(503, "مهلت پاسخ دستیار به پایان رسید. دوباره تلاش کنید.", "AI_DEADLINE");
    const models = await this.models();
    if (request.signal?.aborted || Date.now() >= request.deadline) throw new ApiError(503, "مهلت پاسخ دستیار به پایان رسید. دوباره تلاش کنید.", "AI_DEADLINE");
    const preference = process.env.GEMINI_MODEL?.trim().replace(/^models\//, "") || "gemini-3.1-flash-lite";
    const rank = (model: Model) => {
      const h = this.catalog.health.get(model.name);
      const version = Math.min(10, Number(/^gemini-(\d+(?:\.\d+)?)-/.exec(model.name)?.[1] ?? 0));
      return (model.name === preference ? 60 : 0) + (h?.success ? 35 : 0)
        + (/flash-lite/.test(model.name) ? 18 : /flash/.test(model.name) ? 10 : 0)
        + version - (/preview|experimental|-exp|latest/.test(model.name) ? 8 : 0)
        - (h?.failures ?? 0)*12 - (h?.latency ?? 0)/1500;
    };
    const ranked = models.filter(model => model.input >= Math.ceil(prompt.length / 2) + 2048 && model.output >= 1024)
      .sort((a,b)=>rank(b)-rank(a) || a.name.localeCompare(b.name));
    const available = ranked.filter(model => (this.catalog.health.get(model.name)?.until ?? 0) <= Date.now()).slice(0,3);
    let invalid: AIProposalValidationError | undefined;
    let corrected = false;
    let attempts = 0;
    for (const model of available) {
      let tryModel = true;
      while (tryModel && request.remaining > 0 && !request.signal?.aborted && Date.now() < request.deadline) {
        tryModel = false;
        attempts++;
        request.remaining--;
        const started = Date.now();
        try {
          const timeout = AbortSignal.timeout(Math.max(1, Math.min(8500, request.deadline-Date.now())));
          const signal = request.signal ? AbortSignal.any([timeout, request.signal]) : timeout;
          const response = await this.ai.models.generateContent({ model: model.name, contents: prompt, config: {
            abortSignal: signal,
            maxOutputTokens: Math.min(model.output, 4096),
            systemInstruction: instructions + (corrected ? " قالب خواسته‌شده را دقیق رعایت کنید و اطلاعات غایب را حدس نزنید." : ""),
            responseMimeType: "application/json",
            ...(schema ? { responseJsonSchema: schema } : {}),
          } });
          const raw = response.text;
          if (!raw?.trim()) throw new AIProposalValidationError("empty_response", "پاسخ مدل");
          const value = parse(raw);
          this.catalog.health.set(model.name, { failures: 0, until: 0, latency: Date.now()-started, success: Date.now() });
          console.info("ai.generation_completed", { requestId: request.requestId, stage, model: model.name, attempts, elapsedMs: Date.now()-started });
          return { value, model: model.name };
        } catch (error) {
          if (request.signal?.aborted) break;
          const malformed = error instanceof AIProposalValidationError;
          const failure = malformed ? { status: 0, retryMs: 0, recoverable: true, reason: error.reason } : providerFailure(error);
          console.warn("ai.generation_attempt_failed", { requestId: request.requestId, stage, model: model.name, attempts, ...failure, elapsedMs: Date.now()-started });
          const old = this.catalog.health.get(model.name);
          const failures = (old?.failures ?? 0) + 1;
          const failedAt = Date.now();
          this.catalog.health.set(model.name, { ...old, failures, until: failedAt + Math.max(Math.min(120_000, 8000 * 2 ** Math.min(failures - 1, 4)), Math.min(failure.retryMs, 300_000)), failedAt, reason: failure.reason, status: failure.status });
          if (!failure.recoverable) throw new ApiError(503, "دستیار موقتاً در دسترس نیست. لطفاً دوباره تلاش کنید.", failure.reason === "access" ? "AI_PROVIDER_ACCESS" : failure.reason === "global_quota" ? "AI_PROVIDER_QUOTA" : "AI_PROVIDER_UNAVAILABLE");
          if (malformed) {
            invalid = error;
            if (!corrected && request.remaining > 0) { corrected = true; tryModel = true; continue; }
          }
          if (failure.status === 404 || failure.reason === "capability") this.catalog.expires = 0;
          const delay = Math.min(350, 50*2**Math.min(attempts,3)) + Math.floor(Math.random()*60);
          if (request.remaining && request.deadline-Date.now()>delay) await new Promise(resolve=>setTimeout(resolve,delay));
        }
      }
    }
    if (invalid && (stage === "intent" || stage === "details")) throw new ApiError(422, invalid.reason === "required_field" ? `برای ادامه، لطفاً ${invalid.label} را مشخص کنید.` : "پیشنهاد نیازمند اصلاح است. نام یا شماره رکورد و تغییر دقیق را در یک پیام بنویسید.", "AI_PROPOSAL_NEEDS_REVISION");
    throw new ApiError(503, "ارتباط با دستیار موقتاً برقرار نشد. لطفاً دوباره تلاش کنید.", "AI_PROVIDER_UNAVAILABLE");
  }
}
