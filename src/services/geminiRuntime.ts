import { GeminiRouter } from "./geminiRouter";

export function configuredGeminiRouter() {
  const fixture = process.env.APP_ENV === "test" && process.env.AI_TEST_GEMINI_URL === "http://127.0.0.1:3311";
  const key = fixture ? "disposable-browser-fixture" : process.env.GEMINI_API_KEY?.trim();
  return key ? new GeminiRouter(key, fixture ? "http://127.0.0.1:3311" : undefined) : null;
}

export function geminiStatus() {
  const provider = configuredGeminiRouter();
  return provider ? { configured: true, ...provider.status() } : {
    configured: false, automatic: true, lastModel: null, lastSuccess: null, connection: "not_configured" as const,
  };
}
