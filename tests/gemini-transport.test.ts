import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import { geminiStatus } from "@/services/ai";
import { GeminiRouter, geminiRequest } from "@/services/geminiRouter";

it("classifies rejected credentials through the real SDK and a disposable loopback transport", async () => {
  const marker = "synthetic-provider-only-detail";
  const detail = {
    error: { code: 400, message: marker, status: "INVALID_ARGUMENT", details: [{
      "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "googleapis.com", reason: "API_KEY_INVALID",
    }] },
  };
  let failDiscovery = true;
  let failGeneration = true;
  let generationCalls = 0;
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.method === "GET" && request.url?.startsWith("/v1beta/models?")) {
      response.statusCode = failDiscovery ? 400 : 200;
      response.end(JSON.stringify(failDiscovery ? detail : {
        models: ["gemini-3.1-flash-lite", "gemini-2.5-flash"].map(name => ({
          name: `models/${name}`, supportedGenerationMethods: ["generateContent"],
        })),
      }));
      return;
    }
    request.resume();
    if (request.method === "POST" && request.url?.includes(":generateContent")) {
      generationCalls += 1;
      response.statusCode = failGeneration ? 400 : 200;
      response.end(JSON.stringify(failGeneration ? detail : {
        candidates: [{ content: { role: "model", parts: [{ text: "OK" }] }, finishReason: "STOP" }],
      }));
      return;
    }
    response.statusCode = 404;
    response.end("{}");
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const port = (server.address() as AddressInfo).port;
    const router = new GeminiRouter("synthetic-key", `http://127.0.0.1:${port}`);
    const run = () => router.generate(geminiRequest(), "Synthetic prompt", "Synthetic instructions", value => value);
    await expect(run()).rejects.toMatchObject({ code: "AI_PROVIDER_ACCESS" });
    expect(router.status()).toMatchObject({ connection: "authentication_failed", lastDiscoveryFailure: { status: 400, reason: "access" } });
    expect(generationCalls).toBe(0);
    failDiscovery = false;
    await expect(run()).rejects.toMatchObject({ code: "AI_PROVIDER_ACCESS" });
    expect(router.status()).toMatchObject({ lastDiscoveryFailure: null, lastFailure: { status: 400, reason: "access" } });
    expect(generationCalls).toBe(1);
    failGeneration = false;
    await expect(run()).resolves.toMatchObject({ value: "OK" });
    expect(generationCalls).toBe(2);
    expect(router.status()).toMatchObject({ connection: "connected" });
    expect(JSON.stringify([router.status(), warn.mock.calls])).not.toContain(marker);
  } finally {
    warn.mockRestore();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}, 15_000);

it("reports the configuration selected by the effective router and never the key", () => {
  vi.stubEnv("APP_ENV", "test");
  vi.stubEnv("GEMINI_API_KEY", "");
  vi.stubEnv("AI_TEST_GEMINI_URL", "http://127.0.0.1:3311");
  try {
    expect(geminiStatus()).toMatchObject({ configured: true, connection: "unverified" });
    vi.stubEnv("APP_ENV", "staging");
    expect(geminiStatus()).toMatchObject({ configured: false, connection: "not_configured" });
    vi.stubEnv("GEMINI_API_KEY", "synthetic-config-status-key");
    const configured = geminiStatus();
    expect(configured).toMatchObject({ configured: true, connection: "unverified" });
    expect(JSON.stringify(configured)).not.toContain("synthetic-config-status-key");
  } finally { vi.unstubAllEnvs(); }
});
