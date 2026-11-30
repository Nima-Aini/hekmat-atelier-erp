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
  const json = (data: Record<string, unknown>) => NextResponse.json({ ...data, requestId }, { headers: { "X-AI-Request-Id": requestId, "Cache-Control": "no-store" } });
  const started = Date.now();
  let stage = "authorization";
  let stageStarted = started;
  const advance = (next: string) => {
    console.info("ai.request_stage", { requestId, stage, durationMs: Date.now() - stageStarted });
    stageStarted = Date.now();
    stage = next;
  };
  try {
    const actor = await getEmployeeContext();
    if (!actor) throw new ApiError(401, "ابتدا وارد حساب کاربری شوید.");
    assertAIAdministrator(actor);
    advance("request");
    const body = await req.json().catch(() => { throw new ApiError(400, "درخواست دستیار معتبر نیست.", "AI_REQUEST_INVALID"); });
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "درخواست دستیار معتبر نیست.");
    if (body.action === "operations") return json({ success: true, operations: await availableAIOperations(actor) });
    if (body.action === "provider_status") return json({ success: true, provider: geminiStatus() });
    if (body.action === "test_provider") {
      advance("provider_test");
      return json({ success: true, provider: await testGemini(providerRequest) });
    }
    if (body.action === "operation_status") {
      advance("operation_status");
      return json({ success: true, status: await getAIOperationStatus(actor, body.confirmationId) });
    }
    if (body.action === "prepare_operation") {
      advance("preparation");
      return json({ success: true, ...await prepareAIOperation(actor, typeof body.operation === "string" ? body.operation : "", body.parameters ?? {}) });
    }
    if (body.action === "cancel_action") {
      advance("cancellation");
      await cancelAIOperation(actor, body.confirmationId);
      return json({ success: true });
    }
    if (body.action === "execute_action") {
      advance("execution");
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
        throw new ApiError(400, "لیست پیام‌های گفتگو الزامی است.", "AI_MESSAGE_REQUIRED");
      }
      advance("proposal");
      const chatRes = await chatWithAI(body.messages, allowedProjectIds, actor.employeeId, unscoped, access, await availableAIOperations(actor), true, providerRequest);
      advance("preparation");
      const prepared = chatRes.actionProposal ? await prepareAIOperation(actor, chatRes.actionProposal.operation, chatRes.actionProposal.parameters) : {};
      if (chatRes.actionProposal && isAIReadOperation(chatRes.actionProposal.operation) && "result" in prepared) {
        advance("explanation");
        const answer = await explainAIReadResult(body.messages, chatRes.actionProposal.operation, prepared.result, providerRequest);
        return json({ success: true, ...answer });
      }
      return json({ success: true, reply: chatRes.reply, modelUsed: chatRes.modelUsed, ...prepared });
    }

    // Default: Analysis / Question
    if (typeof body.question !== "string" || !body.question.trim() || body.question.length > 12000) {
      throw new ApiError(400, "متن سوال الزامی است.", "AI_QUESTION_REQUIRED");
    }

    advance("analysis");
    const result = await queryAIAssistant(body.question, allowedProjectIds, actor.employeeId, unscoped, access, providerRequest);
    return json({ success: true, result });
  } catch (error) {
    console.warn("ai.request_failed", { requestId, stage, code: error instanceof ApiError ? error.code || `HTTP_${error.status}` : "UNEXPECTED" });
    const response = apiError(error instanceof ApiError ? error
      : new ApiError(500, "درخواست دستیار انجام نشد. دوباره تلاش کنید.", "AI_UNEXPECTED_ERROR"), `AI ${stage}`);
    const body = await response.json();
    return NextResponse.json({ ...body, requestId, code: body.code || `AI_HTTP_${response.status}`,
      retryable: [502, 503, 504].includes(response.status) && !["execution", "cancellation"].includes(stage),
    }, { status: response.status, headers: { "X-AI-Request-Id": requestId, "Cache-Control": "no-store" } });
  } finally {
    console.info("ai.request_finished", { requestId, stage, durationMs: Date.now() - started, stageDurationMs: Date.now() - stageStarted });
  }
}
