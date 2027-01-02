"use client";

import { useState } from "react";
import { toJalaliDate, toLatinDigits } from "@/lib/dateUtils";
import { parseInstallmentDates } from "@/lib/contractPaymentPlan";
import { atelierToast } from "@/lib/atelierFeedback";
import type { AmendmentPrice, previewAmendmentAmounts } from "@/services/studio/contractAmendment";
import { AtelierModal } from "./AtelierModal";

type Preview = Awaited<ReturnType<typeof previewAmendmentAmounts>>;
type Contract = {
  id: string;
  contractNumber: string;
  discountAmount: string;
  depositAmount: string;
  typeMetadata?: { __paymentPlan?: { expectedDeposit?: string; dueDates?: string[] } };
  items: { id: string; title: string; quantity: string; unitPrice: string }[];
};
type Item = AmendmentPrice["items"][number] & { key: string };
const title = "ویرایش قرارداد تأییدشده";
const labels = { personnel: "پرسنل", equipment: "تجهیزات", rental: "اجاره" };
const inputClass = "atelier-input w-full";
const normalize = (value: string) => toLatinDigits(value.trim()).replace(/[٬,]/g, "").replace(/٫/g, ".");
const displayDates = (dates: string[]) => dates.map(date => toJalaliDate(date)).join("، ");
const money = (value: string) => {
  const negative = value.startsWith("-");
  const [whole, fractions] = (negative ? value.slice(1) : value).split(".");
  return `${negative ? "−" : ""}${BigInt(whole).toLocaleString("fa-IR")}${fractions && fractions !== "00" ? `٫${toLocaleDigits(fractions)}` : ""} تومان`;
};
const toLocaleDigits = (digits: string) => digits.replace(/\d/g, digit => Number(digit).toLocaleString("fa-IR"));

export function ContractAmendmentDialog({ contract, onClose, onSaved }: {
  contract: Contract; onClose: () => void; onSaved: () => void;
}) {
  const originalPlan = contract.typeMetadata?.__paymentPlan;
  const [replaceDates, setReplaceDates] = useState(false);
  const [dates, setDates] = useState(displayDates(originalPlan?.dueDates ?? []));
  const [items, setItems] = useState<Item[]>(() => contract.items.map(item => ({
    key: item.id, itemId: item.id, title: item.title, quantity: item.quantity, unitPrice: item.unitPrice,
  })));
  const [discount, setDiscount] = useState(contract.discountAmount);
  const [deposit, setDeposit] = useState(originalPlan?.expectedDeposit ?? contract.depositAmount);
  const [reason, setReason] = useState("");
  const [review, setReview] = useState<{ proposal: AmendmentPrice; preview: Preview; requestKey: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const endpoint = `/api/atelier/contracts/${encodeURIComponent(contract.id)}/amendment`;

  function updateItem(key: string, changes: Partial<Item>) {
    setItems(rows => rows.map(row => row.key === key ? { ...row, ...changes } : row));
  }

  async function send(data: unknown) {
    const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
    const body = await response.json();
    if (!response.ok || !body.success) throw new Error(body.error || "عملیات اصلاحیه انجام نشد.");
    return body;
  }

  async function preview() {
    const originalDates = originalPlan?.dueDates ?? [];
    let dueDates: string[] | undefined;
    if (replaceDates) {
      dueDates = dates === displayDates(originalDates) ? originalDates : dates.trim() ? parseInstallmentDates(dates) : [];
    }
    const expectedDeposit = normalize(deposit);
    const proposal: AmendmentPrice = {
      items: items.map(({ itemId, title, quantity, unitPrice }) => ({
        itemId, title, quantity: normalize(quantity), unitPrice: normalize(unitPrice),
      })),
      discountAmount: normalize(discount), expectedDeposit,
      ...(dueDates ? { paymentPlan: { expectedDeposit, dueDates } } : { useExistingInstallmentDates: true }),
    };
    const body = await send({ action: "preview", proposal });
    setReview({ proposal, preview: body.preview, requestKey: crypto.randomUUID() });
    setConfirmed(false);
  }

  async function submit() {
    if (busy) return;
    if (review && (!confirmed || review.preview.itemChanges.removalBlocked || review.preview.installmentChanges.blocker)) return;
    setBusy(true);
    setError("");
    try {
      if (!review) {
        await preview();
        return;
      }
      await send({ action: "apply", confirmed: true, input: {
        ...review.proposal, expectedRevision: review.preview.revision, confirmationSnapshot: review.preview.confirmationSnapshot, requestKey: review.requestKey, reason: reason.trim(),
      } });
      atelierToast("اصلاحیهٔ قرارداد ثبت شد.", "success");
      onSaved();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "عملیات اصلاحیه انجام نشد.");
    } finally { setBusy(false); }
  }

  return <AtelierModal title={title} wide onClose={busy ? () => undefined : onClose}>
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <p className="text-sm">قرارداد {contract.contractNumber}</p>
      {error && <p role="alert" className="text-red-500">{error}</p>}
      {!review ? <fieldset disabled={busy} className="space-y-4">
        <legend className="atelier-label">اقلام قرارداد</legend>
        {items.map((item, index) => <div key={item.key} className="atelier-panel grid gap-2 p-3 sm:grid-cols-4">
          <label><span className="atelier-label">عنوان ردیف {index + 1}</span><input required className={inputClass} value={item.title ?? ""} onChange={event => updateItem(item.key, { title: event.target.value })} /></label>
          <label><span className="atelier-label">تعداد ردیف {index + 1}</span><input required inputMode="decimal" className={inputClass} value={item.quantity} onChange={event => updateItem(item.key, { quantity: event.target.value })} /></label>
          <label><span className="atelier-label">قیمت واحد ردیف {index + 1}</span><input required inputMode="decimal" className={inputClass} value={item.unitPrice} onChange={event => updateItem(item.key, { unitPrice: event.target.value })} /></label>
          <button type="button" className="atelier-button-secondary self-end" onClick={() => setItems(rows => rows.filter(row => row.key !== item.key))}>حذف ردیف {index + 1}</button>
        </div>)}
        <button type="button" className="atelier-button-secondary" disabled={items.length >= 50} onClick={() => setItems(rows => [...rows, { key: crypto.randomUUID(), title: "", quantity: "1", unitPrice: "0" }])}>افزودن قلم</button>
        <div className="grid gap-3 sm:grid-cols-2">
          <label><span className="atelier-label">تخفیف (تومان)</span><input required inputMode="decimal" className={inputClass} value={discount} onChange={event => setDiscount(event.target.value)} /></label>
          <label><span className="atelier-label">بیعانهٔ توافقی (تومان)</span><input required inputMode="decimal" className={inputClass} value={deposit} onChange={event => setDeposit(event.target.value)} /></label>
        </div>
        <label className="flex items-start gap-2"><input type="checkbox" checked={replaceDates} onChange={event => setReplaceDates(event.target.checked)} />سررسید اقساط را تغییر می‌دهم</label>
        {replaceDates && <label><span className="atelier-label">سررسید اقساط به شمسی، جداشده با ویرگول</span><input className={inputClass} placeholder="۱۴۰۶/۰۱/۱۵، ۱۴۰۶/۰۲/۱۵" value={dates} onChange={event => setDates(event.target.value)} /></label>}
        <label><span className="atelier-label">دلیل اصلاح</span><textarea required minLength={3} maxLength={500} className={inputClass} value={reason} onChange={event => setReason(event.target.value)} /></label>
        <button disabled={!items.length || reason.trim().length < 3} className="atelier-button">پیش‌نمایش اصلاحیه</button>
      </fieldset> : <>
        <AmendmentSummary preview={review.preview} />
        <p className="text-sm">دلیل اصلاح: {reason.trim()}</p>
        <label className="flex items-start gap-2"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />جزئیات اصلاحیه را خواندم و تأیید می‌کنم.</label>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} className="atelier-button-secondary" onClick={() => { setReview(null); setError(""); }}>بازگشت به ویرایش</button>
          <button className="atelier-button" disabled={busy || !confirmed || review.preview.itemChanges.removalBlocked || Boolean(review.preview.installmentChanges.blocker)}>ثبت اصلاحیه</button>
        </div>
      </>}
    </form>
  </AtelierModal>;
}

function AmendmentSummary({ preview }: { preview: Preview }) {
  const totals = [["مبلغ قبلی", preview.previous], ["مبلغ جدید", preview.total], ["اختلاف", preview.difference],
    ["دریافت ثبت‌شده", preview.received], ["مانده", preview.outstanding], ["اعتبار مشتری", preview.credit]];
  return <div className="space-y-3">
    <dl className="grid grid-cols-2 gap-3 text-sm">{totals.map(([label, amount]) => <div className="contents" key={label}>
      <dt>{label}</dt><dd>{money(amount)}</dd>
    </div>)}</dl>
    <ul className="space-y-1 text-sm">
      {preview.itemChanges.proposed.map((item, index) => <li key={item.itemId ?? index}>{item.itemId ? "حفظ" : "افزودن"}: {item.title}{item.dependencies.length ? ` · ${item.dependencies.map(type => labels[type]).join("، ")}` : ""}</li>)}
      {preview.itemChanges.removed.map(item => <li key={item.itemId}>{item.dependencies.length ? "حذف مسدود" : "حذف"}: {item.title}{item.dependencies.length ? ` · ${item.dependencies.map(type => labels[type]).join("، ")}` : ""}</li>)}
    </ul>
    {preview.installmentChanges.preserved && <p className="text-sm">برنامهٔ فعلی اقساط و تخصیص دریافت‌ها حفظ می‌شود.</p>}
    <div className="grid gap-3 text-sm sm:grid-cols-2">
      {([["اقساط قبلی", preview.installmentChanges.previous], ["اقساط پیشنهادی", preview.installmentChanges.proposed]] as const).map(([label, installments]) => <div key={label}>
        <p className="font-semibold">{label}</p>
        {installments.length ? <ul>{installments.map((item, index) => <li key={index}>{toJalaliDate(item.dueDate)} · {money(item.amount)}</li>)}</ul> : <p>بدون قسط</p>}
      </div>)}
    </div>
    {preview.installmentChanges.blocker && <p role="alert" className="text-red-500">{preview.installmentChanges.blocker}</p>}
    {preview.itemChanges.removalBlocked && <p role="alert" className="text-red-500">برای ثبت اصلاحیه، ردیف‌های دارای وابستگی را حفظ کنید.</p>}
  </div>;
}
