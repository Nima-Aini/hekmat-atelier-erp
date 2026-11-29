export const DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite";

export function geminiModels(preference = process.env.GEMINI_MODEL) {
  const preferred = preference?.trim() || DEFAULT_GEMINI_MODEL;
  if (!/^gemini-[a-z0-9][a-z0-9.-]{0,80}$/.test(preferred)) {
    throw new Error("GEMINI_MODEL must be a Gemini model name without a path.");
  }
  const fallback = preferred === DEFAULT_GEMINI_MODEL ? "gemini-flash-latest" : DEFAULT_GEMINI_MODEL;
  return [preferred, fallback] as const;
}
