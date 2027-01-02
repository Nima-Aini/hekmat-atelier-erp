import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eligibleModels, GeminiRouter, geminiRequest } from "@/services/geminiRouter";
import { AIProposalValidationError } from "@/services/aiProposalSchema";

const generateContent = vi.hoisted(() => vi.fn());
vi.mock("@google/genai", () => ({ GoogleGenAI: class { models = { generateContent }; } }));

const flash = "gemini-99-flash";
const lite = "gemini-99-flash-lite";
const alternative = "gemini-98-flash";
const item = (name: string, methods = ["generateContent"]) => ({ name: `models/${name}`, supportedGenerationMethods: methods });
const catalog = (...names: string[]) => Response.json({ models: names.map(name => item(name)) });
const rejected = (status: number) => Object.assign(new Error("provider returned an error"), { status });
const parse = (text: string) => {
  if (text !== "ok") throw new AIProposalValidationError("invalid_shape", "پاسخ");
  return text;
};
let nextKey = 0;
const create = () => new GeminiRouter(`test-key-${++nextKey}`);
const run = (router: GeminiRouter) => router.generate(geminiRequest(), "question", "instructions", parse, { type: "string" }, "details");
beforeEach(() => {
  generateContent.mockReset();
  vi.stubEnv("GEMINI_MODEL", "auto");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("selects future text models while excluding specialist and premium models by default", () => {
  const rows = [item(flash), item(lite), item("gemini-99-pro"), item("gemini-99-flash-image"),
    item("gemini-99-flash-live"), item("gemini-99-flash-retired"), item("gemini-97-flash", ["embedContent"])];
  expect(eligibleModels(rows).map(model => model.name)).toEqual([flash, lite]);
  expect(eligibleModels(rows, true).map(model => model.name)).toContain("gemini-99-pro");
});

it("discovers later pages once across simultaneous requests and reuses the catalog", async () => {
  const discover = vi.fn().mockImplementationOnce(async () => Response.json({ models: [item(flash)], nextPageToken: "next" }))
    .mockImplementationOnce(async () => catalog(lite));
  vi.stubGlobal("fetch", discover);
  generateContent.mockResolvedValue({ text: "ok" });
  const router = create();
  await expect(Promise.all([run(router), run(router)])).resolves.toEqual([{ value: "ok", model: lite }, { value: "ok", model: lite }]);
  await run(router);
  expect(discover).toHaveBeenCalledTimes(2);
  expect(new URL(discover.mock.calls[1][0]).searchParams.get("pageToken")).toBe("next");
});

it.each([408, 429, 500, 502, 503, 504, 404])("falls back after HTTP %i and skips the model during cooldown", async status => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => catalog(flash, lite)));
  generateContent.mockRejectedValueOnce(rejected(status)).mockResolvedValue({ text: "ok" });
  const router = create();
  await expect(run(router)).resolves.toEqual({ model: flash, value: "ok" });
  await run(router);
  expect(generateContent.mock.calls.map(([request]) => request.model)).toEqual([lite, flash, flash]);
});

it("corrects malformed output once then advances through the ranked models", async () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => catalog(flash, lite, alternative)));
  generateContent.mockResolvedValueOnce({ text: "" }).mockResolvedValueOnce({ text: "{}" })
    .mockRejectedValueOnce(rejected(503)).mockResolvedValue({ text: "ok" });
  await expect(run(create())).resolves.toEqual({ model: flash, value: "ok" });
  expect(generateContent.mock.calls.map(([request]) => request.model)).toEqual([lite, lite, alternative, flash]);
});

it("rejects malformed catalogs and does not submit generation when access is rejected", async () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementationOnce(async () => Response.json({ models: {} }))
    .mockImplementationOnce(async () => new Response(null, { status: 403 })));
  await expect(run(create())).rejects.toMatchObject({ code: "AI_MODEL_DISCOVERY_UNAVAILABLE" });
  await expect(run(create())).rejects.toMatchObject({ code: "AI_PROVIDER_ACCESS" });
  expect(generateContent).not.toHaveBeenCalled();
});

it("stops generation after a non-recoverable access error", async () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => catalog(flash, lite)));
  generateContent.mockRejectedValue(rejected(403));
  await expect(run(create())).rejects.toMatchObject({ code: "AI_PROVIDER_ACCESS" });
  expect(generateContent).toHaveBeenCalledTimes(1);
});

it("limits the generation budget shared across stages", async () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => catalog(lite)));
  generateContent.mockResolvedValue({ text: "ok" });
  const router = create();
  const request = { ...geminiRequest(), remaining: 1 };
  await router.generate(request, "first", "instructions", parse);
  await expect(router.generate(request, "second", "instructions", parse)).rejects.toMatchObject({ code: "AI_DEADLINE" });
  expect(generateContent).toHaveBeenCalledTimes(1);
});


it("prefers the default and accepts a server configured model", async () => {
  const preferred = "gemini-3.1-flash-lite";
  vi.stubEnv("GEMINI_MODEL", undefined);
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => catalog(lite, preferred)));
  generateContent.mockResolvedValue({ text: "ok" });
  await expect(run(create())).resolves.toMatchObject({ model: preferred });
  vi.stubEnv("GEMINI_MODEL", `models/${lite}`);
  await expect(run(create())).resolves.toMatchObject({ model: lite });
});

it("exposes only safe provider failure metadata for operational diagnosis", async () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => catalog(flash)));
  generateContent.mockRejectedValue(rejected(403));
  const router = create();
  await expect(run(router)).rejects.toMatchObject({ code: "AI_PROVIDER_ACCESS" });
  expect(router.status()).toMatchObject({ automatic: true, lastModel: null, lastSuccess: null, lastFailure: { model: flash, reason: "access", status: 403 } });
  expect(JSON.stringify(router.status())).not.toContain("test-key");
});

it("classifies structured invalid credentials during discovery without leaking provider text", async () => {
  const marker = "synthetic-provider-only-value";
  const invalidKey = { error: { message: marker, details: [{
    "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "googleapis.com", reason: "API_KEY_INVALID",
  }] } };
  const logger = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(invalidKey, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ error: { message: marker.repeat(1024) } }, { status: 400 }))
      .mockResolvedValueOnce(catalog(lite)));
    generateContent.mockResolvedValue({ text: "ok" });
    const router = create();
    await expect(run(router)).rejects.toMatchObject({ code: "AI_PROVIDER_ACCESS" });
    expect(router.status().lastDiscoveryFailure).toMatchObject({ status: 400, reason: "access" });
    expect(generateContent).not.toHaveBeenCalled();
    const unrelated = create();
    expect(unrelated.status().lastDiscoveryFailure).toBeNull();
    await expect(run(unrelated)).rejects.toMatchObject({ code: "AI_MODEL_DISCOVERY_UNAVAILABLE" });
    expect(await run(router)).toMatchObject({ model: lite });
    expect(router.status().lastDiscoveryFailure).toBeNull();
    expect(JSON.stringify([router.status(), unrelated.status(), logger.mock.calls])).not.toContain(marker);
  } finally { logger.mockRestore(); }
});

it("stops model fallback when the SDK reports structured invalid credentials", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(catalog(lite, flash)));
  const message = JSON.stringify({ error: { details: [{
    "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "googleapis.com", reason: "API_KEY_INVALID",
  }] } });
  generateContent.mockRejectedValue(Object.assign(new Error(message), { status: 400 }));
  const router = create();
  await expect(run(router)).rejects.toMatchObject({ code: "AI_PROVIDER_ACCESS" });
  expect(generateContent).toHaveBeenCalledTimes(1);
  expect(router.status().lastFailure).toMatchObject({ status: 400, reason: "access" });
});
