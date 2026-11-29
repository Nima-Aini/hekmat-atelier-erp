import { expect, it } from "vitest";
import { DEFAULT_GEMINI_MODEL, geminiModels } from "@/lib/geminiModel";

it("prefers Flash-Lite for blank configuration and never makes the moving alias the default", () => {
  expect(geminiModels("  ")).toEqual([DEFAULT_GEMINI_MODEL, "gemini-flash-latest"]);
});
it("uses an explicit supported model name as primary and falls back to Flash-Lite", () => {
  expect(geminiModels(" gemini-3.5-flash ")).toEqual(["gemini-3.5-flash", DEFAULT_GEMINI_MODEL]);
  expect(() => geminiModels("https://example.com/key")).toThrow("GEMINI_MODEL");
});
