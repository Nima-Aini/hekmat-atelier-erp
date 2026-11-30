import { randomUUID } from "node:crypto";
import { ApiError, apiError, assertUuidWithMessage } from "@/lib/apiError";
import { NextResponse } from "next/server";
import { assertAIAdministrator, getEmployeeContext } from "@/services/access";
import { queryAIAssistant, chatWithAI, explainAIReadResult, geminiStatus, testGemini } from "@/services/ai";
import { availableAIOperations, cancelAIOperation, isAIReadOperation, prepareAIOperation, executeAIOperation, getAIOperationStatus } from "@/services/aiOperations";

import { geminiRequest } from "@/services/geminiRouter";

export async function POST(req: Request) {
  const requestId = randomUUID();
  const providerRequest = geminiRequest(req.signal, requestId);
  const json = (data: Record<string, unknown>) => NextResponse.json(data, { headers: { "X-AI-Request-Id": requestId, "Cache-Control": "no-store" } });
  let stage = "authorization";
  try {
    const actor = await getEmployeeContext();
    if (!actor) throw new ApiError(401, "ابتدا وارد حساب کاربری شوید.");
    assertAIAdministrator(actor);
    stage = "request";
    const body = await req.json().catch(() => { throw new ApiError(400, "درخواست دستیار معتبر نیست.", "AI_REQUEST_INVALID"); });
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "درخواست دستیار معتبر نیست.");
    if (body.action === "operations") return json({ success: true, operations: await availableAIOperations(actor) });
    if (body.action === "provider_status") return json({ success: true, provider: geminiStatus() });
    if (body.action === "test_provider") {
      stage = "provider_test";
      return json({ success: true, provider: await testGemini(providerRequest) });
    }
    if (body.action === "operation_status") {
      stage = "operation_status";
      return json({ success: true, status: await getAIOperationStatus(actor, body.confirmationId) });
    }
    if (body.action === "prepare_operation") {
      stage = "preparation";
      return json({ success: true, ...await prepareAIOperation(actor, typeof body.operation === "string" ? body.operation : "", body.parameters ?? {}) });
    }
    if (body.action === "cancel_action") {
      stage = "cancellation";
      await cancelAIOperation(actor, body.confirmationId);
      return json({ success: true });
    }
    if (body.action === "execute_action") {
      stage = "execution";
      return json({ success: true, ...await executeAIOperation(actor, body.confirmationId, body.confirmed, body.phrase) });
    }
    if (body.projectId != null) assertUuidWithMessage(body.projectId, "شناسه محدوده پروژه معتبر نیست.", "AI_PROJECT_ID_INVALID");
    const allowedProjectIds = body.projectId ? [body.projectId] : null;
    const unscoped = allowedProjectIds === null;
    const access = { finance: true, wages: true };

    if (body.action === "chat") {
      if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > 50 ||
        body.messages.some((message: unknown) => {
          if (!message || typeof message !== "object") return true;
          const { role, content } = message as Record<string, unknown>;
          return !["user", "model", "assistant"].includes(String(role)) || typeof content !== "string" || content.length > 12000;
        })) {
        return NextResponse.json({ success: false, error: "لیست پیام‌های گفتگو الزامی است." }, { status: 400 });
      }
      stage = "proposal";
      const chatRes = await chatWithAI(body.messages, allowedProjectIds, actor.employeeId, unscoped, access, await availableAIOperations(actor), true, providerRequest);
      stage = "preparation";
      const prepared = chatRes.actionProposal ? await prepareAIOperation(actor, chatRes.actionProposal.operation, chatRes.actionProposal.parameters) : {};
      if (chatRes.actionProposal && isAIReadOperation(chatRes.actionProposal.operation) && "result" in prepared) {
        const answer = await explainAIReadResult(body.messages, chatRes.actionProposal.operation, prepared.result, providerRequest);
        return json({ success: true, ...answer });
      }
      return json({ success: true, reply: chatRes.reply, modelUsed: chatRes.modelUsed, ...prepared });
    }

    // Default: Analysis / Question
    if (typeof body.question !== "string" || !body.question.trim() || body.question.length > 12000) {
      return NextResponse.json({ success: false, error: "متن سوال الزامی است." }, { status: 400 });
    }

    const result = await queryAIAssistant(body.question, allowedProjectIds, actor.employeeId, unscoped, access, providerRequest);
    return json({ success: true, result });
  } catch (error) {
    console.warn("ai.request_failed", { requestId, stage, code: error instanceof ApiError ? error.code || `HTTP_${error.status}` : "UNEXPECTED" });
    const response = apiError(error, `AI ${stage}`);
    response.headers.set("X-AI-Request-Id", requestId);
    return response;
  }
}
