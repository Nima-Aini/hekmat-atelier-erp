import { randomUUID } from "node:crypto";
import { ApiError, apiError, assertUuidWithMessage } from "@/lib/apiError";
import { NextResponse } from "next/server";
import { assertAIAdministrator, canAccessPermission, getEmployeeContext } from "@/services/access";
import { queryAIAssistant, chatWithAI, testGemini, interpretDraftMessage, type ChatMessage } from "@/services/ai";
import { availableAIOperations, cancelAIOperation, isAIReadOperation, prepareAIOperation, executeAIOperation, getAIOperationStatus } from "@/services/aiOperations";

import { activeCreationDraft, cancelCreationDraft, continueCreationDraft, recognizeCreation, startContractFields, startReservationFields, startCreationDraft, isEditDraft, resumeCreationDraft, draftCatalog, contractTypeOptions, suspendedContractOptions, startCustomerForContract, startNaturalCustomerEdit, recoverContractCustomer } from "@/services/aiCreationDrafts";
import { isCreation } from "@/services/aiCreations";
import { customerFieldRequest, mobileRequest } from "@/services/aiDraftInput";
import { presentBusinessDetail } from "@/services/aiBusinessDetails";
import { isBusinessCollection, readBusinessInformation, recognizeBusinessRead } from "@/services/aiBusinessReads";
import { moneyUnits, fixedMoney } from "@/lib/contractPaymentPlan";
import { managementReports } from "@/lib/aiBusinessContract";
import { toLatinDigits } from "@/lib/dateUtils";
import { geminiRequest } from "@/services/geminiRouter";
import { geminiStatus } from "@/services/geminiRuntime";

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
    if (body.action === "draft_status") return json({ success: true, draft: await activeCreationDraft(actor) });
    if (body.action==="draft_catalog" || body.action==="draft_types") {
      const result=body.action==="draft_catalog" ? await draftCatalog(actor,body.draftId,body.draftRevision,false)
        : await contractTypeOptions(actor,body.draftId,body.draftRevision);
      return json({success:true,...result,reply:result.business.reply});
    }
    if (body.action==="draft_new_customer") {
      const next=await startCustomerForContract(actor,body.draftId,body.draftRevision);
      return json({success:true,...next,reply:next.draft?.reply ?? "جزئیات ثبت مشتری را بررسی کنید."});
    }
    if (body.action==="draft_edit") {
      assertUuidWithMessage(body.draftId);
      const fields: Record<string,string> = {"مشتری":"مشتری","شماره همراه":"شماره همراه","نام":"نام","عنوان":"عنوان","پکیج و خدمت":"پکیج و خدمت","بیعانهٔ موردانتظار":"بیعانهٔ موردانتظار","تخفیف":"تخفیف","درصد تخفیف":"درصد تخفیف","تعداد اقساط":"تعداد اقساط","سررسید اقساط":"سررسید اقساط","عنوان قلم دستی":"عنوان قلم دستی","مبلغ قلم دستی":"مبلغ قلم دستی"};
      if (typeof body.field!=="string" || !Object.hasOwn(fields,body.field) || typeof body.value!=="string" || !body.value.trim() || body.value.length>200)
        throw new ApiError(400,"فیلد یا مقدار ویرایش معتبر نیست.");
      const next=await continueCreationDraft(actor,body.draftId,`اصلاح ${fields[body.field]}: ${body.value}`,undefined,undefined,body.draftRevision);
      return json({success:true,...next,reply:next.reply ?? next.draft?.reply ?? ("confirmation" in next && next.confirmation ? "پیش‌نمایش آماده است." : "پیش‌نمایش ساخته نشد. وضعیت پیش‌نویس را بررسی کنید.")});
    }
    if (body.action === "draft_choice") {
      assertUuidWithMessage(body.draftId);
      if (body.contractType !== undefined) {
        if (typeof body.contractType !== "string" || body.contractType.length>200) throw new ApiError(400,"نوع قرارداد معتبر نیست.");
      } else if (body.catalogOption !== undefined) {
        if (typeof body.catalogOption !== "string" || body.catalogOption.length > 200) throw new ApiError(400,"گزینهٔ کاتالوگ معتبر نیست.");
      } else if (body.timeOption === undefined) assertUuidWithMessage(body.customerId);
      else if (typeof body.timeOption !== "string" || body.timeOption.length > 40) throw new ApiError(400, "زمان پیشنهادی معتبر نیست.");
      const next = await continueCreationDraft(actor, body.draftId, "", body.customerId, body.timeOption,body.draftRevision,body.catalogOption,undefined,body.contractType);
      return json({ success: true, ...next, reply: next.reply ?? next.draft?.reply ?? ("confirmation" in next && next.confirmation ? "پیش‌نمایش آماده است." : "پیش‌نمایش ساخته نشد. وضعیت پیش‌نویس را بررسی کنید.") });
    }
    if (body.action === "draft_cancel" || body.action === "draft_suspend") {
      const draft=await cancelCreationDraft(actor,body.draftId,body.draftRevision,body.action==="draft_suspend");
      return json({ success: true,draft });
    }
    if (body.action === "draft_resume") {
      if (body.selectedDraftId!==undefined) assertUuidWithMessage(body.selectedDraftId);
      const draft=await resumeCreationDraft(actor,body.draftId,body.draftRevision,Boolean(body.selectedDraftId),body.selectedDraftId);
      return json({ success: true,draft });
    }
    if (body.action === "operations") return json({ success: true, operations: await availableAIOperations(actor) });
    if (body.action === "provider_status") return json({ success: true, provider: geminiStatus() });
    if (body.action === "test_provider") {
      advance("provider_test");
      return json({ success: true, provider: await testGemini(providerRequest) });
    }
    if (body.action === "operation_status") {
      advance("operation_status");
      const status=await getAIOperationStatus(actor,body.confirmationId);
      return json({success:true,status,draft:await recoverContractCustomer(actor,body.confirmationId,status)});
    }
    if (body.action === "prepare_operation") {
      advance("preparation");
      return json({ success: true, ...await prepareAIOperation(actor, typeof body.operation === "string" ? body.operation : "", body.parameters ?? {}) });
    }
    if (body.action === "cancel_action") {
      advance("cancellation");
      await cancelAIOperation(actor, body.confirmationId);
      return json({success:true,draft:await recoverContractCustomer(actor,body.confirmationId,"cancelled")});
    }
    if (body.action === "execute_action") {
      advance("execution");
      const result=await executeAIOperation(actor,body.confirmationId,body.confirmed,body.phrase);
      return json({success:true,...result,draft:await recoverContractCustomer(actor,body.confirmationId,"verified")});
    }
    if (body.projectId != null) assertUuidWithMessage(body.projectId, "شناسه محدوده پروژه معتبر نیست.", "AI_PROJECT_ID_INVALID");
    const allowedProjectIds = body.projectId ? [body.projectId] : null;
    const unscoped = allowedProjectIds === null;
    const access = {
      finance: await canAccessPermission(actor, "studio.finance.view", body.projectId),
      wages: await canAccessPermission(actor, "studio.personnel.finance.view", body.projectId),
    };

    if ((body.action === "business_page" || body.action === "business_view") && body.kind === "view") {
      const page = body.action === "business_view" ? 1 : body.page;
      if (!Number.isInteger(page) || page < 1 || page > 10000 || typeof body.operation !== "string" ||
          !isAIReadOperation(body.operation) || typeof body.question !== "string" || body.question.length > 12000) {
        throw new ApiError(400, "درخواست مشاهده معتبر نیست.");
      }
      const parameters = body.parameters ?? {};
      if (body.operation === "customers_list" || body.operation === "finance_read") {
        const read = body.operation === "customers_list"
          ? { kind: "customers" as const, search: typeof parameters?.query?.search === "string" ? parameters.query.search.slice(0, 200) : undefined }
          : { kind: "finance" as const, period: body.question };
        const business = await readBusinessInformation(actor, read, allowedProjectIds, page);
        return json({ success: true, reply: business.reply, business });
      }
      const paged = ["projects_list","personnel_list","equipment_list"].includes(body.operation);
      const full = paged ? { ...parameters, query: { ...parameters.query, page: String(page), pageSize: "20" } } : parameters;
      const prepared = await prepareAIOperation(actor, body.operation, full);
      const read = { kind: "view" as const, operation: body.operation, parameters, question: body.question };
      const business = presentBusinessDetail(body.operation, "result" in prepared ? prepared.result : undefined, body.question, page, read);
      if (!business) throw new ApiError(422, "نتیجهٔ این خواندن قالب قابل نمایش ندارد.");
      return json({ success: true, reply: business.reply, business });
    }
    if (body.action === "business_page") {
      const read = body.kind === "customers" && (body.search == null || typeof body.search === "string" && body.search.length <= 200)
        ? { kind: "customers" as const, search: body.search as string | undefined }
        : body.kind === "finance" && typeof body.period === "string" && body.period.length <= 12000 ? { kind: "finance" as const, period: body.period }
        : body.kind === "management" && managementReports.includes(body.report) && typeof body.period === "string" && body.period.length <= 12000
          ? { kind: "management" as const, report: body.report as typeof managementReports[number], period: body.period }
        : body.kind === "debtors" ? { kind: "debtors" as const }
          : isBusinessCollection(body.kind) && (body.filter === undefined || ["today", "tomorrow", "upcoming", "next_week", "active", "signed", "draft", "cancelled", "maintenance"].includes(body.filter))
            ? { kind: body.kind, filter: body.filter as string | undefined } : null;
      if (!read || !Number.isInteger(body.page) || body.page < 1 || body.page > 10000) throw new ApiError(400, "صفحهٔ درخواستی معتبر نیست.");
      return json({ success: true, business: await readBusinessInformation(actor, read, allowedProjectIds, body.page) });
    }
    if (body.action === "chat") {
      if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > 50 ||
        body.messages.some((message: unknown) => {
          if (!message || typeof message !== "object") return true;
          const { role, content } = message as Record<string, unknown>;
          return !["user", "model", "assistant"].includes(String(role)) || typeof content !== "string" || content.length > 12000;
        })) {
        throw new ApiError(400, "لیست پیام‌های گفتگو الزامی است.", "AI_MESSAGE_REQUIRED");
      }
      const userMessages = (body.messages as ChatMessage[]).filter(message => message.role === "user");
      const latest = userMessages.at(-1)?.content;
      let readOnlyFallback = false;
      if (typeof latest==="string") {
        if (/^(?:در (?:وسط|میانهٔ?)|فرض کن|مثلاً|اگر .*بپرس|به عنوان مثال)/u.test(latest.trim())) {
          return json({success:true,reply:"این پیام را به‌عنوان مثال در نظر گرفتم. اگر قصد اجرای کاری دارید، درخواست مستقیم آن را بنویسید."});
        }
        if (/پکیج|خدمت/u.test(latest) && /چیا|چی داریم|کدام|فهرست|لیست|نمایش|چه .*داریم/u.test(latest)) {
          const result=await draftCatalog(actor,body.draftId,body.draftRevision,/پکیج/u.test(latest)&&!/خدمت/u.test(latest));
          return json({success:true,...result,reply:result.business.reply});
        }
        const configuredTypes = /نوع قرارداد|انواع قرارداد/u.test(latest) && /چه|کدام|داریم|فهرست|لیست/u.test(latest);
        const needsType = body.draftId && /^(?:نمی[‌ ]?دونم|نمی[‌ ]?دانم)[.!؟ ]*$/u.test(latest.trim())
          && /نوع قرارداد/u.test((await activeCreationDraft(actor))?.missing ?? "");
        if (configuredTypes || needsType) {
          const result=await contractTypeOptions(actor,body.draftId,body.draftRevision);
          return json({success:true,...result,reply:result.business.reply});
        }
      }

      const customerDetail = latest?.trim().match(/^پرونده(?:ٔ)? مشتری\s+(.{2,130}?)(?:\s+(?:را|رو)\s+(?:نمایش بده|بگو))?[.!؟? ]*$/u);
      if (customerDetail) {
        const prepared = await prepareAIOperation(actor, "customer_read", { targetRef: customerDetail[1] });
        const business = presentBusinessDetail("customer_read", "result" in prepared ? prepared.result : undefined, "", 1, {kind:"view",operation:"customer_read",parameters:{targetRef:customerDetail[1]},question:""});
        if (business) return json({ success: true, reply: business.reply, business });
      }
      const requestedRead = typeof latest === "string" && !/ثبت کن|ویرایش کن|حذف کن|تغییر بده/.test(latest)
        ? /رویدادهای تقویم/.test(latest) ? "calendar_events_list" : /^تقویم/.test(latest) && !/ظرفیت|بار کاری|شلوغ|تراکم/.test(latest) ? "calendar_read" : /فهرست برنامه.ریزی|لیست برنامه.ریزی/.test(latest) ? "planning_list"
          : /فهرست مراجعات|لیست مراجعات/.test(latest) ? "daily_visits_list" : /تنظیمات کسب.وکار/.test(latest) ? "settings_read" : undefined
        : undefined;
      if (requestedRead) {
        const prepared = await prepareAIOperation(actor, requestedRead, {});
        const business = presentBusinessDetail(requestedRead, "result" in prepared ? prepared.result : undefined, latest ?? "", 1,
          { kind: "view", operation: requestedRead, parameters: {}, question: latest ?? "" });
        if (business) return json({ success: true, reply: business.reply, business });
      }
      const followPreviousList = typeof latest === "string" && /همه.*(?:یه|یک) صفحه/.test(latest);
      const read = typeof latest === "string" ? recognizeBusinessRead(followPreviousList ? userMessages.at(-2)?.content ?? latest : latest) : undefined;
      if (read) {
        advance("business_read");
        const business = await readBusinessInformation(actor, read, allowedProjectIds);
        return json({ success: true, reply: business.reply, business });
      }
      if (typeof latest === "string") {
        const installment = latest.trim().match(/^دریافت قسط ([^؛]+)؛ قرارداد: ([^؛]+)؛ مبلغ: ([^؛]+)؛ حساب: ([^؛]+)؛ روش: ([a-z_]+)$/u);
        if (installment) {
          const prepared = await prepareAIOperation(actor, "installment_pay", { targetRef: installment[2],
            input: { installmentRef: "قسط " + toLatinDigits(installment[1]), amount: Number(fixedMoney(moneyUnits(installment[3], "مبلغ دریافت"))), accountRef: installment[4], paymentMethod: installment[5] } });
          return json({ success: true, reply: "پیش‌نمایش دریافت قسط آماده است.", ...prepared });
        }
        const withReceipt = latest.trim().match(/^(?:پیش[‌ -]?)?قرارداد\s+(\S+)\s+(?:را|رو)\s+(?:تأیید|تایید) کن؛ دریافت بیعانه: ([^؛]+)؛ حساب: ([^؛]+)؛ روش: ([a-z_]+)$/u);
        if (withReceipt) {
          const prepared = await prepareAIOperation(actor, "contract_approve", { targetRef: withReceipt[1],
            input: { depositReceipt: withReceipt[2], accountRef: withReceipt[3], paymentMethod: withReceipt[4] } });
          return json({ success: true, reply: "پیش‌نمایش تأیید و ثبت دریافت آماده است.", ...prepared });
        }
        const approval = latest.trim().match(/^(?:پیش[‌ -]?)?قرارداد\s+([^\s]+)\s+(?:را|رو)\s+(?:تأیید|تایید) کن[.! ]*$/u);
        if (approval) {
          const prepared = await prepareAIOperation(actor, "contract_approve", { targetRef: approval[1] });
          return json({ success: true, reply: "پیش‌نمایش تأیید پیش‌قرارداد آماده است.", ...prepared });
        }
        const cancellation = latest.trim().match(/^قرارداد\s+([^\s]+)\s+(?:را|رو)\s+باطل کن[.، ]*\s*(?:به دلیل|دلیل[:：])\s*(.{3,2000})$/u);
        if (cancellation) {
          const prepared = await prepareAIOperation(actor, "contract_cancel", { targetRef: cancellation[1], input: { reason: cancellation[2] } });
          return json({ success: true, reply: "پیش‌نمایش ابطال و آثار مالی آماده است.", ...prepared });
        }
        const reservationEdit = latest.trim().match(/^زمان رزرو\s+(.+?)\s+(?:را|رو)\s+به\s+(.+?)\s+تغییر بده[.! ]*$/u);
        if (reservationEdit) {
          const prepared = await prepareAIOperation(actor, "reservation_update", { targetRef: reservationEdit[1], input: { date: reservationEdit[2] } });
          return json({ success: true, reply: "پیش‌نمایش تغییر زمان رزرو آماده است.", ...prepared });
        }
        const draftReply = (result: Awaited<ReturnType<typeof startCreationDraft>>) =>
          json({ success:true, ...result, reply:"reply" in result && result.reply ? result.reply : result.draft?.reply ?? ("confirmation" in result && result.confirmation ? "پیش‌نمایش آماده است." : "پیش‌نمایش ساخته نشد. وضعیت پیش‌نویس را بررسی کنید.") });
        const start = (operation: Parameters<typeof startCreationDraft>[1], fields?: Record<string,string>) =>
          startCreationDraft(actor,operation,fields,body.draftId,body.draftRevision);
        if (/^(?:برگرد به|ادامه بده|ادامهٔ)\s*(?:قرارداد قبلی|پیش‌نویس قبلی)?[.! ]*$/u.test(latest.trim())) {
          const active=await activeCreationDraft(actor);
          if (/قرارداد قبلی/u.test(latest) || !active) {
            const options=await suspendedContractOptions(actor);
            if (options.length>1) return json({success:true,reply:"کدام پیش‌قرارداد را ادامه دهیم؟",resumeChoices:options});
          }
          const draft=active && !/قبلی/u.test(latest) ? active : await resumeCreationDraft(actor,body.draftId,body.draftRevision,/قرارداد/u.test(latest));
          return json({success:true,draft,reply:draft?.reply ?? "پیش‌نویسی برای ادامه پیدا نشد."});
        }
        if (/^(?:لغو کن|از اول شروع کن|قرارداد رو فعلاً? بیخیال)[.! ]*$/u.test(latest.trim())) {
          const draft=await cancelCreationDraft(actor,body.draftId,body.draftRevision,/بیخیال/u.test(latest));
          return json({success:true,draft:draft??null,reply:"پیش‌نویس از این گفتگو خارج شد."});
        }
        const edit = latest.trim().match(/^ویرایش (مشتری|قرارداد|رزرو|پرسنل|تجهیز|تنظیمات)(?: را)? (?:شروع کن|انجام بده)[.! ]*$/u);
        if (edit) {
          const operations = {"مشتری":"customer_update","قرارداد":"contract_update","رزرو":"reservation_update","پرسنل":"personnel_update","تجهیز":"equipment_update","تنظیمات":"settings_update"} as const;
          const operation=operations[edit[1] as keyof typeof operations];
          return draftReply(await start(operation,operation==="customer_update" ? {_genericEdit:"yes"} : undefined));
        }
        const editField=customerFieldRequest(latest);
        if (editField?.target) return draftReply(await startNaturalCustomerEdit(actor,editField.target,editField.field,body.draftId,body.draftRevision));
        if (body.draftId && /^(?:(?:یه|یک) )?(?:مشتری جدید(?:ه| (?:می[‌ ]?خوام بزنم|بساز|ثبت کن))?|هنوز ثبتش نکردم)[.!؟ ]*$/u.test(latest.trim())) {
          const active=await activeCreationDraft(actor);
          if (active?.label==="ثبت پیش‌قرارداد") return draftReply(await startCustomerForContract(actor,body.draftId,body.draftRevision));
        }
        const mobileEdit = mobileRequest(latest);
        if (mobileEdit) return draftReply(await start("customer_update",mobileEdit));
        if (/^نیاز (?:به )?اجاره(?:ٔ)? تجهیز ثبت کن[.! ]*$/u.test(latest.trim())) return draftReply(await start("planning_rental_create"));
        const assignment = latest.trim().match(/^تخصیص (تجهیز|پرسنل) ثبت کن[.! ]*$/u);
        if (assignment) return draftReply(await start(assignment[1] === "تجهیز" ? "planning_equipment_assign" : "planning_personnel_assign"));
        const creation = recognizeCreation(latest);
        if (creation) return draftReply(await start(creation,creation==="contract_create" ? startContractFields(latest) : creation==="reservation_create" ? startReservationFields(latest) : undefined));
        if (typeof body.draftId==="string") {
          if (/پیش.نمایش/u.test(latest)) return draftReply(await continueCreationDraft(actor,body.draftId,"",undefined,undefined,body.draftRevision));
          if (/^(?:آیا|چرا|چطور|لطفا بگو)|[؟?]|(?:\s+[^ ]+){9}/u.test(latest)) {
            const active=await activeCreationDraft(actor);
            if (!active || active.id!==body.draftId || active.revision!==body.draftRevision) throw new ApiError(409,"پیش‌نویس این گفتگو تغییر کرده است. صفحه را تازه کنید.","AI_DRAFT_STALE");
            const interpretation=await interpretDraftMessage(latest,active.label,active.missing,providerRequest);
            if (interpretation.intent==="cancel") {
              await cancelCreationDraft(actor,body.draftId,body.draftRevision);
              return json({success:true,draft:null,reply:"پیش‌نویس لغو شد."});
            }
            if (interpretation.intent==="related_read") {
              return json({success:true,draft:active,reply:active.missing ?? active.reply});
            }
            if (["answer","selection","correction","preview","continue"].includes(interpretation.intent)) {
              return draftReply(await continueCreationDraft(actor,body.draftId,latest,undefined,undefined,body.draftRevision,undefined,interpretation));
            }
            readOnlyFallback=interpretation.intent!=="new_operation";
          } else {
            return draftReply(await continueCreationDraft(actor,body.draftId,latest,undefined,undefined,body.draftRevision));
          }
        }
      }
      advance("proposal");
      const operations = (await availableAIOperations(actor)).filter(item=>!readOnlyFallback || !item.mutation);
      const chatRes = await chatWithAI(body.messages, allowedProjectIds, actor.employeeId, unscoped, access, operations, true, providerRequest);
      advance("preparation");
      if (chatRes.incompleteOperation && (isEditDraft(chatRes.incompleteOperation) || isCreation(chatRes.incompleteOperation) || chatRes.incompleteOperation==="customer_update")) {
        const next=await startCreationDraft(actor,chatRes.incompleteOperation,chatRes.incompleteOperation==="customer_update" ? {_genericEdit:"yes"} : {},body.draftId,body.draftRevision);
        return json({success:true,...next,reply:next.draft?.reply ?? chatRes.reply});
      }
        if (chatRes.actionProposal?.operation === "customers_list" || chatRes.actionProposal?.operation === "finance_read") {
          const business = await readBusinessInformation(actor, chatRes.actionProposal.operation === "customers_list"
            ? { kind: "customers", search: chatRes.actionProposal.parameters.query?.search }
            : { kind: "finance", period: latest ?? "" }, allowedProjectIds);
          return json({ success: true, reply: business.reply, business });
        }
      const prepared = chatRes.actionProposal ? await prepareAIOperation(actor, chatRes.actionProposal.operation, chatRes.actionProposal.parameters) : {};
      if (chatRes.actionProposal && isAIReadOperation(chatRes.actionProposal.operation) && "result" in prepared) {
        const business = presentBusinessDetail(chatRes.actionProposal.operation, prepared.result, latest ?? "", 1, {kind:"view", ...chatRes.actionProposal, question:latest ?? ""});
        if (business) return json({ success: true, reply: business.reply, business });
        throw new ApiError(422, "نتیجهٔ این خواندن قالب قابل نمایش ندارد. بخش مربوطه را در سامانه باز کنید.");
      }
      return json({ success: true, reply: chatRes.reply, modelUsed: chatRes.modelUsed, ...prepared });
    }

    // Default: Analysis / Question
    if (typeof body.question !== "string" || !body.question.trim() || body.question.length > 12000) {
      throw new ApiError(400, "متن سوال الزامی است.", "AI_QUESTION_REQUIRED");
    }

    advance("analysis");
    const read = recognizeBusinessRead(body.question);
    if (read) {
      const business = await readBusinessInformation(actor, read, allowedProjectIds);
      return json({ success: true, result: { answer: business.reply, facts: [], recommendations: [], business } });
    }
    const result = await queryAIAssistant(body.question, allowedProjectIds, actor.employeeId, unscoped, access, providerRequest);
    return json({ success: true, result });
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined;
    const sqlState = cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string" && /^[0-9A-Z]{5}$/.test(cause.code)
      ? cause.code : undefined;
    console.warn("ai.request_failed", { requestId, stage, code: error instanceof ApiError ? error.code || `HTTP_${error.status}` : "UNEXPECTED", sqlState });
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
