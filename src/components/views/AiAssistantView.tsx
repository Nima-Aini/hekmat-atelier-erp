"use client";

import type { AIConfirmation, AIConfirmationRequest, AIConfirmationStatus } from "@/lib/aiActionContract";
import type { BusinessResult } from "@/lib/aiBusinessContract";
import { BusinessResultCard } from "./AiBusinessResultCard";
import { AIRequestError, requestAI, type DraftView } from "@/lib/aiApiClient";
import React, { useEffect, useRef, useState } from "react";
import { BarChart3, Bot, MessageSquare, RefreshCw, Send, ShieldCheck, Sparkles, Trash2, User, Zap } from "lucide-react";

interface AiAssistantViewProps { selectedProjectId: string | null; }
interface ChatMsg { role: "user" | "model" | "assistant"; content: string; timestamp?: string; modelUsed?: string; business?: BusinessResult; }


const timeLabel = () => new Date().toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" });
const welcome = (): ChatMsg => ({
  role: "model",
  content: "سلام؛ من دستیار حکمت آتلیه هستم. می‌توانم اطلاعات مجاز شما را بررسی و عملیات برنامه را پیشنهاد کنم. هر تغییر فقط پس از نمایش جزئیات و تأیید صریح شما، با همان مجوزهای حساب شما اجرا می‌شود.",
  timestamp: timeLabel(),
});

const providerConnectionMessage = {
  authentication_failed: "آخرین تلاش برای احراز هویت Gemini رد شد.",
  temporarily_unavailable: "آخرین تلاش برای اتصال به Gemini موفق نبود.",
} as const;

export const AiAssistantView: React.FC<AiAssistantViewProps> = ({ selectedProjectId }) => {
  const [mode, setMode] = useState<"chat" | "analysis">("chat");
  const [messages, setMessages] = useState<ChatMsg[]>([welcome()]);
  const [chatInput, setChatInput] = useState("");
  const [draftEdit, setDraftEdit] = useState<{label:string;value:string} | null>(null);
  const [chatLoading, setChatLoading] = useState(false);
  const [analysisQuestion, setAnalysisQuestion] = useState("");
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisResult, setAnalysisResult] = useState<{ answer: string; facts: string[]; recommendations: string[]; business?: BusinessResult } | null>(null);
  const [confirmation, setConfirmation] = useState<AIConfirmation | null>(null);
  const [resumeChoices, setResumeChoices] = useState<{id:string;label:string}[]>([]);
  const [draft, setDraft] = useState<DraftView | null>(null);
  const [phrase, setPhrase] = useState("");
  const [checkRequired, setCheckRequired] = useState(false);
  const [providerMessage, setProviderMessage] = useState("");
  const [provider, setProvider] = useState<{ configured: boolean; lastModel: string | null; lastSuccess: string | null; connection?: string } | null>(null);
  const [providerBusy, setProviderBusy] = useState(false);
  const [analysisError, setAnalysisError] = useState("");
  const chatBottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => { if (mode === "chat") chatBottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages, mode]);

  useEffect(() => {
    let active = true;
    void requestAI({ action: "draft_status" }).then(data => { if (active) setDraft(data.draft); }).catch(() => undefined);
    const recovery=sessionStorage.getItem("atelier-ai-confirmation");
    if (recovery) {
      try {
        const saved=JSON.parse(recovery) as {confirmation:AIConfirmation};
        if (typeof saved.confirmation?.confirmationId==="string") {setConfirmation(saved.confirmation);setCheckRequired(true);}
      } catch { sessionStorage.removeItem("atelier-ai-confirmation"); }
    }
    void requestAI({ action: "provider_status" }).then(({ provider }) => {
      if (active && typeof provider?.configured === "boolean") setProvider(provider);
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (confirmation) sessionStorage.setItem("atelier-ai-confirmation", JSON.stringify({confirmation}));
  }, [confirmation]);

  const newConversation = async () => {
    if (chatLoading || confirmation) return;
    setChatLoading(true);
    try {
      await requestAI({action:"draft_suspend",draftId:draft?.id,draftRevision:draft?.revision});
      setDraft(null);
      setMessages([welcome()]);
      setChatInput("");
    } catch (error) {
      appendError(error instanceof AIRequestError ? error.message : "آغاز گفتگوی تازه انجام نشد.");
    } finally { setChatLoading(false); }
  };
  const appendError = (message: string) => setMessages(previous => [...previous, { role: "model", content: `⚠️ ${message}`, timestamp: timeLabel() }]);
  const handleSendChat = async (suggestion?: string) => {
    const text = (suggestion || chatInput).trim();
    if (!text || chatLoading || confirmation) return;
    const userMessage: ChatMsg = { role: "user", content: text, timestamp: timeLabel() };
    const history = [...messages, userMessage];
    setMessages(history); setChatInput(""); setChatLoading(true);
    try {
      const result = await requestAI({ action: "chat", messages: history.slice(-12).map(message => ({
        role: message.role === "assistant" ? "model" : message.role, content: message.content,
      })), projectId: selectedProjectId, draftId: draft?.id, draftRevision: draft?.revision });
      setMessages(previous => [...previous, {
        role: "model", content: result.reply, business: result.business,
        timestamp: timeLabel(),
      }]);
      setConfirmation(result.confirmation ?? null);
      if (result.draft !== undefined) setDraft(result.draft);
      setResumeChoices(result.resumeChoices ?? []);
      setPhrase("");
    } catch (error) { appendError(error instanceof AIRequestError ? error.message + (error.requestId && error.uncertain ? ` کد پیگیری ${error.requestId}` : "") : "ارتباط با سرور برقرار نشد."); }
    finally { setChatLoading(false); }
  };

  const handleAnalysis = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!analysisQuestion.trim() || analysisLoading) return;
    setAnalysisLoading(true);
    setAnalysisError("");
    try {
      const result = await requestAI({ action: "analysis", question: analysisQuestion, projectId: selectedProjectId });
      setAnalysisResult(result.result);
    } catch (error) { setAnalysisError(error instanceof AIRequestError ? error.message : "ارتباط با سرور برقرار نشد."); }
    finally { setAnalysisLoading(false); }
  };

  const closeProposal = (content: string) => {
    setMessages(previous => [...previous, { role: "model", content, timestamp: timeLabel() }]);
    setConfirmation(null);
    sessionStorage.removeItem("atelier-ai-confirmation");
    setCheckRequired(false);
  };

  const handleProposal = async (action: "execute_action" | "cancel_action", revise = false) => {
    if (!confirmation || checkRequired || chatLoading) return;
    setChatLoading(true);
    const confirmationId = confirmation.confirmationId;
    if (action==="execute_action") sessionStorage.setItem("atelier-ai-confirmation",JSON.stringify({confirmation}));
    try {
      const completed = action === "execute_action" ? await requestAI({ action, confirmationId, confirmed: true, phrase } satisfies AIConfirmationRequest) : undefined;
      const cancelled = action === "cancel_action" ? await requestAI({ action, confirmationId } satisfies AIConfirmationRequest) : undefined;
      const resumed=completed?.draft ?? cancelled?.draft;
      if (resumed) setDraft(resumed);
      closeProposal(action === "execute_action" ? completed?.outcome.summary || `«${confirmation.label}» اعمال شد و نتیجه در سامانه تأیید شد.`
        : revise ? "پیشنهاد قبلی لغو شد. تغییرات دلخواه را بنویسید." : "پیشنهاد لغو شد.");
    } catch (error) {
      if (!(error instanceof AIRequestError) || error.uncertain ||
          (error.code !== "AI_DELIBERATE_CONFIRMATION_REQUIRED")) {
        setCheckRequired(true);
        appendError("برای ادامه، وضعیت همین پیشنهاد را از سامانه استعلام کنید.");
      }
      if (error instanceof AIRequestError) appendError(error.message);
    } finally { setChatLoading(false); }
  };

  const checkProposal = async () => {
    if (!confirmation || chatLoading) return;
    setChatLoading(true);
    try {
      const { status, draft: resumed } = await requestAI({ action: "operation_status", confirmationId: confirmation.confirmationId });
      const messagesByStatus: Record<AIConfirmationStatus, string> = {
        verified: `«${confirmation.label}» اعمال شد و نتیجه در سامانه تأیید شد.`,
        unverified: "اجرای عملیات ثبت شده است. بازخوانی نتیجه کامل نشد. رکورد را بررسی کنید.",
        pending: "پیشنهاد هنوز در انتظار تأیید شماست.",
        expired: "زمان تأیید پایان یافته است. برای ادامه پیشنهاد تازه‌ای بسازید.",
        cancelled: "پیشنهاد لغو شده است.",
        failed: "اجرای عملیات ناموفق بود. پیش از تهیه پیشنهاد تازه، رکورد را بررسی کنید.",
        processing: "نتیجه هنوز ثبت نشده است. کمی بعد وضعیت را بررسی کنید.",
      };
      if (resumed) setDraft(resumed);
      const message = messagesByStatus[status];
      if (status === "pending" || status === "processing") {
        setCheckRequired(status === "processing");
        appendError(message);
      } else closeProposal(message);
    } catch (error) {
      if (error instanceof AIRequestError && error.code === "AI_CONFIRMATION_UNAVAILABLE") closeProposal(error.message);
      else appendError(error instanceof AIRequestError ? error.message : "استعلام وضعیت انجام نشد.");
    } finally { setChatLoading(false); }
  };

  const testProvider = async () => {
    if (providerBusy) return;
    setProviderBusy(true);
    try {
      const { provider } = await requestAI({ action: "test_provider" });
      if (typeof provider?.lastModel !== "string") throw new AIRequestError("نتیجه آزمون قابل خواندن نیست.");
      setProvider(provider);
      setProviderMessage("ارتباط با Gemini برقرار است.");
    } catch (error) {
      setProviderMessage(error instanceof AIRequestError ? error.message : "آزمون ارتباط انجام نشد.");
      await requestAI({ action: "provider_status" }).then(({ provider }) => {
        if (typeof provider?.configured === "boolean") setProvider(provider);
      }).catch(() => undefined);
    }
    finally { setProviderBusy(false); }
  };

  const prompts = ["قرارداد های امروز را بگو", "فردا چه برنامه هایی داریم؟", "چه تجهیزاتی باید اجاره شوند؟", "کدام رزروها نزدیک هستند؟", "کدام مشتری بیشترین مانده را دارد؟", "امروز چه پرسنلی درگیر هستند؟"];

  return <div className="space-y-6">
    {!!resumeChoices.length && <div className="flex flex-wrap gap-2" aria-label="پیش‌قراردادهای معلق">
      {resumeChoices.map(choice=><button key={choice.id} className="atelier-button-secondary" disabled={chatLoading || Boolean(confirmation)} onClick={async()=>{
        setChatLoading(true);
        try {
          const result=await requestAI({action:"draft_resume",draftId:draft?.id,draftRevision:draft?.revision,selectedDraftId:choice.id});
          setDraft(result.draft);
          setResumeChoices([]);
        } catch(error) { appendError(error instanceof AIRequestError ? error.message : "ادامهٔ قرارداد ممکن نشد."); }
        finally { setChatLoading(false); }
      }}>{choice.label}</button>)}
    </div>}
    {draft && <section className="atelier-panel space-y-2 p-4 text-sm">
      <h3 className="font-bold">{draft.label}</h3>
      <p>{draft.reply}</p>
      {draft.summary?.length > 0 && <dl className="grid gap-1 sm:grid-cols-2">{draft.summary.map((row,index) =>
        <div key={row.label + index} className="break-words"><dt className="inline font-semibold">{row.label} </dt><dd className="inline">{row.value}</dd>
        {["مشتری","شماره همراه","نام","عنوان","پکیج و خدمت","بیعانهٔ موردانتظار","تخفیف","درصد تخفیف","تعداد اقساط","سررسید اقساط","عنوان قلم دستی","مبلغ قلم دستی"].includes(row.label) && <button type="button" className="mr-2 underline" disabled={chatLoading}
          onClick={()=>setDraftEdit({label:row.label,value:row.value})}>ویرایش</button>}</div>)}</dl>}
      {draft.label==="ثبت پیش‌قرارداد" && <div className="flex flex-wrap gap-2">
        {[["پکیج‌ها و خدمات","پکیج و خدمت چی داریم؟"],["نوع قرارداد","چه نوع قراردادهایی داریم؟"],["مشتری جدید","مشتری جدید"],
          ["حذف تخفیف","بدون تخفیف"],["حذف بیعانه","بیعانه رو حذف کن"],["حذف اقساط","اقساط نمیخواد"]].map(([label,message])=>
          <button key={label} type="button" className="atelier-button-secondary" disabled={chatLoading || Boolean(confirmation)} onClick={()=>void handleSendChat(message)}>{label}</button>)}
      </div>}
      {draft.missing && draft.missing!==draft.reply && <p>{draft.missing}</p>}
      {draftEdit && <form className="flex flex-wrap gap-2" onSubmit={async event=>{
        event.preventDefault();
        if (chatLoading || !draftEdit.value.trim()) return;
        setChatLoading(true);
        try {
          const result=await requestAI({action:"draft_edit",draftId:draft.id,draftRevision:draft.revision,field:draftEdit.label,value:draftEdit.value});
          setDraft(result.draft??null); setConfirmation(result.confirmation??null); setDraftEdit(null);
        } catch (error) {appendError(error instanceof AIRequestError ? error.message : "ویرایش پیش‌نویس انجام نشد.");}
        finally {setChatLoading(false);}
      }}><label>{draftEdit.label} <input className="atelier-input" value={draftEdit.value} onChange={event=>setDraftEdit({...draftEdit,value:event.target.value})}/></label>
        <button type="submit" className="atelier-button-secondary" disabled={chatLoading}>ثبت در پیش‌نویس</button>
        <button type="button" className="atelier-button-secondary" onClick={()=>setDraftEdit(null)}>انصراف</button></form>}
      <button type="button" className="atelier-button-secondary" disabled={chatLoading} onClick={()=>void handleSendChat("پیش‌نمایش")}>ادامهٔ پیش‌نویس</button>
      {draft.choices?.map(choice => <button key={choice.id} type="button" className="atelier-button-secondary ml-2" disabled={chatLoading} onClick={async () => {
        setChatLoading(true);
        try {
          const result = await requestAI({ action: "draft_choice", draftId: draft.id, draftRevision:draft.revision, ...(choice.kind === "time" ? { timeOption: choice.id } : choice.kind === "catalog" ? {catalogOption:choice.id} : choice.kind === "contractType" ? {contractType:choice.id} : { customerId: choice.id }) });
          setDraft(result.draft ?? null);
          setConfirmation(result.confirmation ?? null);
        } catch (error) { appendError(error instanceof AIRequestError ? error.message : "انتخاب مشتری انجام نشد."); }
        finally { setChatLoading(false); }
      }}>{choice.label} {choice.hint}</button>)}
      <button type="button" className="atelier-button-secondary" disabled={chatLoading} onClick={async () => {
        setChatLoading(true);
        try { const result=await requestAI({ action: "draft_cancel",draftId:draft.id,draftRevision:draft.revision }); setDraft(result.draft??null); }
        catch { appendError("لغو پیش‌نویس انجام نشد."); }
        finally { setChatLoading(false); }
      }}>لغو پیش‌نویس</button>
    </section>}
    {confirmation && <section className="atelier-panel space-y-3 p-5 text-sm">
      <h3 className="font-bold">{confirmation.label}</h3>
      <p>رکورد {confirmation.targetLabel || "جدید"}</p>
      {confirmation.amount != null && <p>مبلغ {Number(confirmation.amount).toLocaleString("fa-IR")} تومان</p>}
      {confirmation.comparison?.length ? <div className="overview-table-scroll">
        <table className="overview-table">
          <thead><tr><th scope="col">فیلد</th><th scope="col">قبل از تغییر</th><th scope="col">بعد از تغییر</th></tr></thead>
          <tbody>{confirmation.comparison.map(row => <tr key={row.field}>
            <td>{row.field}</td><td>{row.before ?? "—"}</td><td>{row.after ?? "—"}</td>
          </tr>)}</tbody>
        </table>
      </div> : null}
      <p>{confirmation.consequences}</p>
      <p className="font-bold">می‌خواهم تغییرات بالا را اعمال کنم. آیا تأیید می‌کنید؟</p>
      {confirmation.requiredPhrase && <label className="block">
        <span className="atelier-label">برای تأیید عبارت «{confirmation.requiredPhrase}» را وارد کنید.</span>
        <input className="atelier-input w-full p-2.5" value={phrase} onChange={event => setPhrase(event.target.value)} />
      </label>}
      <div className="flex flex-wrap gap-3">
        <button disabled={chatLoading || checkRequired || Boolean(confirmation.requiredPhrase && confirmation.requiredPhrase !== phrase)} className="atelier-button" onClick={() => void handleProposal("execute_action")}>تأیید و اعمال تغییرات</button>
        <button disabled={chatLoading || checkRequired} className="atelier-button-secondary" onClick={() => void handleProposal("cancel_action")}>لغو</button>
        <button disabled={chatLoading || checkRequired} className="atelier-button-secondary" onClick={() => void handleProposal("cancel_action", true)}>اصلاح پیشنهاد</button>
        {checkRequired && <button disabled={chatLoading} className="atelier-button-secondary" onClick={() => void checkProposal()}>استعلام وضعیت عملیات</button>}
      </div>
    </section>}
    <section className="atelier-panel-red p-4 sm:flex sm:items-center sm:justify-between">
      <div><h2 className="flex items-center gap-2 text-xl font-bold text-white"><span className="flex h-10 w-10 items-center justify-center rounded-xl border border-red-700/50 bg-red-950/40"><Bot className="h-6 w-6 text-red-300" /></span>دستیار هوش مصنوعی</h2><p className="mr-12 mt-1 text-xs text-zinc-500">تحلیل داده‌های واقعی و عملیات تأییدشده با مجوزهای شما</p></div>
      <div className="mt-4 flex rounded-xl border border-red-950 bg-black/50 p-1 sm:mt-0">
        <button onClick={() => setMode("chat")} className={`flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold ${mode === "chat" ? "bg-red-700 text-white" : "text-zinc-400"}`}><MessageSquare className="h-3.5 w-3.5" />گفتگو</button>
        <button onClick={() => setMode("analysis")} className={`flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold ${mode === "analysis" ? "bg-red-700 text-white" : "text-zinc-400"}`}><BarChart3 className="h-3.5 w-3.5" />جمع‌بندی</button>
      </div>
    </section>

    <details className="atelier-panel space-y-3 p-4 text-sm">
      <summary className="cursor-pointer font-bold">تنظیمات اتصال دستیار</summary>
      <p>انتخاب خودکار مدل Gemini</p>
      {provider && <p>{provider.configured ? "کلید اتصال در سرور ثبت شده است." : "کلید اتصال در سرور تنظیم نشده است."}</p>}
      {provider?.connection && Object.hasOwn(providerConnectionMessage, provider.connection) &&
        <p>{providerConnectionMessage[provider.connection as keyof typeof providerConnectionMessage]}</p>}
      {provider?.lastSuccess && <p>آخرین اتصال موفق {new Date(provider.lastSuccess).toLocaleString("fa-IR")} · {provider.lastModel}</p>}
      <button className="atelier-button-secondary" disabled={providerBusy} onClick={() => void testProvider()}>آزمون اتصال Gemini</button>
      {providerMessage && <p role="status">{providerMessage}</p>}
    </details>

    {mode === "chat" && <section className="flex h-[650px] flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/70 shadow-2xl">
      <header className="flex items-center justify-between border-b border-slate-800 bg-slate-950/60 px-4 py-3"><div className="flex items-center gap-2 text-xs"><ShieldCheck className="h-4 w-4 text-emerald-400" /><strong className="text-white">دستیار عملیاتی امن</strong><span className="text-emerald-400">تغییر فقط با تأیید شما</span></div><button disabled={chatLoading || Boolean(confirmation)} onClick={() => void newConversation()} className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-red-400"><Trash2 className="h-3.5 w-3.5" />گفتگوی جدید</button></header>
      <div className="flex-1 space-y-4 overflow-y-auto p-4">{messages.map((message, index) => { const user = message.role === "user"; return <div key={`${index}-${message.timestamp}`} className={`flex gap-3 ${user ? "flex-row-reverse" : "flex-row"}`}><div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${user ? "bg-blue-600 text-white" : "border border-purple-500/30 bg-purple-600/30 text-purple-300"}`}>{user ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4" />}</div><div className={`max-w-[85%] rounded-2xl p-3.5 text-xs leading-6 ${user ? "rounded-tr-none bg-blue-600 text-white" : "rounded-tl-none border border-slate-800 bg-slate-950 text-slate-200"}`}><p className="whitespace-pre-wrap">{message.content}</p>{message.business && <BusinessResultCard result={message.business} projectId={selectedProjectId} />}<div className="mt-2 flex justify-between border-t border-slate-800/50 pt-1 text-[9px] opacity-70"><span>{message.timestamp}</span></div></div></div>; })}{chatLoading && <div className="flex items-center gap-2 text-xs text-slate-400"><RefreshCw className="h-4 w-4 animate-spin text-purple-400" />در حال بررسی درخواست شما…</div>}<div ref={chatBottomRef} /></div>
      <div className="flex items-center gap-2 overflow-x-auto border-t border-slate-800/80 bg-slate-950/40 px-4 py-2 text-[11px]"><span className="flex shrink-0 items-center gap-1 text-slate-500"><Zap className="h-3 w-3 text-amber-400" />پرسش سریع:</span>{prompts.map(prompt => <button key={prompt} onClick={() => void handleSendChat(prompt)} className="shrink-0 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-slate-300 hover:border-red-700">{prompt}</button>)}</div>
      <form onSubmit={event => { event.preventDefault(); void handleSendChat(); }} className="flex items-center gap-2 border-t border-slate-800 bg-slate-950 p-3"><input aria-label="پرسش از دستیار" placeholder="درباره قرارداد، رزرو، برنامه یا تجهیزات بپرسید…" value={chatInput} onChange={event => setChatInput(event.target.value)} disabled={chatLoading || Boolean(confirmation)} className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-900 px-4 py-2.5 text-xs text-white focus:border-red-600 focus:outline-none" /><button type="submit" disabled={chatLoading || Boolean(confirmation) || !chatInput.trim()} className="flex shrink-0 items-center gap-2 rounded-xl bg-red-700 px-5 py-2.5 text-xs font-semibold text-white disabled:opacity-50"><Send className="h-4 w-4" />ارسال</button></form>
    </section>}

    {mode === "analysis" && <div className="space-y-6"><form onSubmit={handleAnalysis} className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-4 shadow-xl sm:flex-row"><input aria-label="موضوع تحلیل" placeholder="مثلاً: وضعیت سودآوری و کارهای عقب‌افتاده این ماه چگونه است؟" value={analysisQuestion} onChange={event => setAnalysisQuestion(event.target.value)} className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-xs text-white focus:border-purple-500 focus:outline-none" /><button type="submit" disabled={analysisLoading || !analysisQuestion.trim()} className="flex items-center justify-center gap-2 rounded-xl bg-purple-600 px-6 py-2.5 text-xs font-semibold text-white disabled:opacity-50">{analysisLoading ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}تحلیل</button></form>
      {analysisError && <p role="alert" className="text-sm">{analysisError}</p>}
      {analysisResult?.business && <BusinessResultCard result={analysisResult.business} projectId={selectedProjectId} />}
      {analysisResult && <section className="space-y-5 rounded-2xl border border-purple-500/30 bg-slate-900/80 p-5 text-xs"><div className="rounded-xl border border-cyan-500/30 bg-cyan-950/20 p-4"><h3 className="mb-2 flex items-center gap-2 text-sm font-bold text-cyan-300"><Bot className="h-4 w-4" />جمع‌بندی تحلیلی</h3><p className="whitespace-pre-wrap leading-7 text-slate-200">{analysisResult.answer}</p></div><div><h3 className="mb-2 font-bold text-purple-300">حقایق عملیاتی</h3><ul className="list-inside list-disc space-y-1 text-slate-300">{analysisResult.facts?.map((fact: string) => <li key={fact}>{fact}</li>)}</ul></div><div className="border-t border-slate-800 pt-4"><h3 className="mb-2 font-bold text-emerald-400">پیشنهادهای قابل بررسی</h3><div className="space-y-2">{analysisResult.recommendations?.map((recommendation: string) => <div key={recommendation} className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-slate-200">{recommendation}</div>)}</div></div></section>}
    </div>}
  </div>;
};
