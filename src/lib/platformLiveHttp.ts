import { callLiveProvision } from "./atelierLiveProvision";
import { PlatformError } from "./platformAccounts";
import { platformJson } from "./platformHttp";

export async function livePlatformResponse(operation: string, body?: Record<string, unknown>) {
  try {
    const reply = await callLiveProvision(operation, body);
    return platformJson(reply.data, reply.status);
  } catch {
    throw new PlatformError(503, "سرویس راه‌اندازی آتلیه در دسترس نیست.");
  }
}
