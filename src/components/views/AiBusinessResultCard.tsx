"use client";

import { useState } from "react";
import type { BusinessResult } from "@/lib/aiBusinessContract";
import { requestAI } from "@/lib/aiApiClient";

export function BusinessResultCard({ result, projectId }: { result: BusinessResult; projectId: string | null }) {
  const [table, setTable] = useState(result.table);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function loadMore() {
    if (!table?.nextPage || !table.read || busy) return;
    setBusy(true);
    setError("");
    try {
      const { business } = await requestAI({ action: "business_page", ...table.read, page: table.nextPage, projectId });
      if (!business.table) throw new Error();
      setTable({ ...business.table, rows: [...table.rows, ...business.table.rows] });
    } catch { setError("دریافت ادامهٔ فهرست ممکن نشد. دوباره تلاش کنید."); }
    finally { setBusy(false); }
  }
  return <section className="mt-3 space-y-3">
    <p className="font-semibold">{result.source}{result.period && ` · ${result.period}`}</p>
    <p>زمان خواندن اطلاعات <time dateTime={result.asOf}>{new Date(result.asOf).toLocaleTimeString("fa-IR", { timeZone: "Asia/Tehran", hour: "2-digit", minute: "2-digit" })}</time></p>
    {result.metrics && <dl className="grid gap-2 sm:grid-cols-2">{result.metrics.map(metric => <div key={metric.label} className="atelier-panel p-2"><dt>{metric.label}</dt><dd className="font-bold">{metric.value}</dd></div>)}</dl>}
    {table && table.rows.length > 0 && <>
      <div className="overview-table-scroll"><table className="overview-table">
        <thead><tr>{table.columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
        <tbody>{table.rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column}>{cell}</td>)}</tr>)}</tbody>
      </table></div>
      <p>{table.rows.length.toLocaleString("fa-IR")} از {table.total.toLocaleString("fa-IR")}</p>
      {table.nextPage && table.read && <button type="button" className="atelier-button-secondary" disabled={busy} onClick={() => void loadMore()}>نمایش بیشتر</button>}
      {!table.nextPage && table.rows.length < table.total && <p>برای مشاهدهٔ باقی رکوردها به بخش {result.source} مراجعه کنید.</p>}
    </>}
    {Boolean(result.recommendations?.length) && <section><h4 className="font-semibold">پیشنهادهای مدیریتی</h4><ol className="list-decimal space-y-1 pr-5">{result.recommendations?.map(text => <li key={text}>{text}</li>)}</ol></section>}
    {result.link && <a className="atelier-button-secondary inline-block" href={result.link.href}>{result.link.label}</a>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
