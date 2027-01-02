"use client";

import { useEffect, useState } from "react";
import { toJalaliDate } from "@/lib/dateUtils";
import type { listContractAmendments } from "@/services/studio/contractAmendment";
import { AtelierModal } from "./AtelierModal";
import { EmptyState, ErrorState, LoadingState } from "./StatusView";

type History = Awaited<ReturnType<typeof listContractAmendments>>;
const money = (value: string | null) => value === null ? "—" : `${Number(value).toLocaleString("fa-IR", { maximumFractionDigits: 2 })} تومان`;

export function ContractAmendmentHistory({ contractId, onClose }: { contractId: string; onClose: () => void }) {
  const [history, setHistory] = useState<History | null>(null);
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/atelier/contracts/${encodeURIComponent(contractId)}/amendment?page=${page}`, { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error || "سوابق اصلاح قرارداد دریافت نشد.");
        if (!controller.signal.aborted) setHistory(data);
      })
      .catch(problem => { if (!controller.signal.aborted) setError(problem instanceof Error ? problem.message : "سوابق اصلاح قرارداد دریافت نشد."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [contractId, page, attempt]);

  function navigate(next: number) {
    setError("");
    setLoading(true);
    if (next === page) setAttempt(value => value + 1);
    else setPage(next);
  }
  return <AtelierModal title="سوابق اصلاح قرارداد" wide onClose={onClose}>
    {loading ? <LoadingState /> : error ? <ErrorState text={error} retry={() => navigate(page)} /> :
      !history?.amendments.length ? <EmptyState text="اصلاحیه‌ای ثبت نشده است." /> :
      <ol className="space-y-3">{history.amendments.map(row => <li className="atelier-panel space-y-2 p-3" key={row.id}>
        <p>{row.reason || "اصلاح قرارداد"}</p>
        <p className="text-sm">{row.actor || "کاربر سیستم"} · {toJalaliDate(row.createdAt, { showTime: true })}</p>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt>مبلغ قبلی</dt><dd>{money(row.previous)}</dd>
          <dt>مبلغ اصلاح‌شده</dt><dd>{money(row.next)}</dd>
          <dt>دریافت ثبت‌شده</dt><dd>{money(row.received)}</dd>
          <dt>مانده</dt><dd>{money(row.outstanding)}</dd>
          <dt>اعتبار مشتری</dt><dd>{money(row.credit)}</dd>
        </dl>
        {row.officialSerial && <p className="text-sm">شمارهٔ سند رسمی هنگام اصلاح: {row.officialSerial}</p>}
        {row.officialRevisionId && <a className="atelier-button-secondary" target="_blank" rel="noopener noreferrer"
          href={`/api/atelier/contracts/${encodeURIComponent(contractId)}/official?revision=${encodeURIComponent(row.officialRevisionId)}`}>
          سند رسمی هنگام اصلاح
        </a>}
        {(row.previousInvoiceItems.length > 0 || row.updatedInvoiceItems.length > 0) && <details>
          <summary className="cursor-pointer">اقلام فاکتور قبل و بعد</summary>
          <div className="grid gap-3 text-sm sm:grid-cols-2">
            {([["قبل", row.previousInvoiceItems], ["بعد", row.updatedInvoiceItems]] as const).map(([label, items]) =>
              <div key={label}><p className="font-semibold">{label}</p><ul>{items.map((item, index) =>
                <li key={index}>{item.title} · {money(item.total)}</li>)}</ul></div>)}
          </div>
        </details>}
      </li>)}</ol>}
    {!loading && !error && (page > 1 || history?.hasMore) && <div className="mt-4 flex gap-2">
      {page > 1 && <button className="atelier-button-secondary" onClick={() => navigate(page - 1)}>صفحهٔ قبل</button>}
      {history?.hasMore && <button className="atelier-button-secondary" onClick={() => navigate(page + 1)}>صفحهٔ بعد</button>}
    </div>}
  </AtelierModal>;
}
