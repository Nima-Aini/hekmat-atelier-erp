export class AIRequestError extends Error {
  constructor(message: string, readonly uncertain = false, readonly code?: string) {
    super(message);
  }
}

export async function requestAI(payload: object): Promise<Record<string, any>> {
  let response: Response;
  try {
    response = await fetch("/api/ai", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload), redirect: "manual", signal: AbortSignal.timeout(45_000),
    });
  } catch {
    throw new AIRequestError("ارتباط با سامانه قطع شد. دوباره تلاش کنید.", true);
  }
  if (response.type === "opaqueredirect" || response.status === 401 || (response.status >= 300 && response.status < 400)) {
    throw new AIRequestError("نشست شما پایان یافته است. دوباره وارد حساب کاربری شوید.", true);
  }
  if (response.status === 403) throw new AIRequestError("دسترسی به دستیار فقط برای مدیر مجاز است.");
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const data = type === "application/json" ? await response.json().catch(() => null) : null;
  if (!data || typeof data !== "object" || typeof data.success !== "boolean") {
    if (response.status === 502 || response.status === 503 || response.status === 504) {
      throw new AIRequestError("سامانه موقتاً در دسترس نیست. کمی بعد دوباره تلاش کنید.", true);
    }
    throw new AIRequestError("پاسخ قابل خواندن از سامانه دریافت نشد. دوباره تلاش کنید.", true);
  }
  if (!response.ok || !data.success) {
    const code = typeof data.code === "string" ? data.code : undefined;
    const safe = typeof data.error === "string" && response.headers.has("X-AI-Request-Id");
    throw new AIRequestError(safe ? data.error : "درخواست دستیار انجام نشد. دوباره تلاش کنید.", response.status >= 500, code);
  }
  return data;
}
