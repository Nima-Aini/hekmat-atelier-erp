"use client";

import { useState } from "react";
import { JalaliDatePicker } from "@/components/ui/JalaliDatePicker";
import { parseJalaliString } from "@/lib/dateUtils";
import { AtelierModal } from "./AtelierModal";

const initial = { period: "all", basis: "registration", category: "all", choice: "primary",
  name: "", phone: "", from: "", to: "", event: "", service: "", pack: "" };
const metrics = { customers: "مشتری", valid: "معتبر", duplicates: "تکراری", invalid: "خالی یا نامعتبر", exported: "خروجی نهایی" };
type Preview = { revision: string; counts: Record<keyof typeof metrics, number> };
type Customer = { id: string; name: string; code: string };
const title = "دریافت شماره مشتریان";
const secondary = "atelier-button-secondary text-sm";
const input = "atelier-input w-full py-2.5";

export function CustomerPhoneExport() {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={secondary} onClick={() => setOpen(true)}>{title}</button>
    {open && <PhoneDialog close={() => setOpen(false)} />}
  </>;
}

function PhoneDialog({ close }: { close: () => void }) {
  const [f, setFilters] = useState(initial);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [rows, setRows] = useState<Customer[]>([]);
  const [more, setMore] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [manual, setManual] = useState(false);
  const without = f.category === "without";

  function change(key: keyof typeof initial, value: string) {
    const next = { ...f, [key]: value };
    if (next.category === "without") {
      next.event = next.service = next.pack = "";
      if (["contract","event"].includes(next.basis)) next.basis = "registration";
    }
    setFilters(next);
    setPreview(null);
    setError("");
    if (key !== "choice") { setRows([]); setSelected([]); setMore(false); }
  }
  async function run(action: "select" | "preview" | "download", append = false) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/atelier/customers/phones", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, filters: { ...f, ids: manual && action !== "select" ? selected : [] },
          after: append ? rows.at(-1)?.id : undefined, revision: preview?.revision }),
      });
      if (!response.ok) throw new Error((await response.json()).error || "دریافت اطلاعات ممکن نشد.");
      if (action === "download") {
        if (!response.headers.get("content-type")?.startsWith("text/plain")) throw new Error("دوباره وارد سامانه شوید.");
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement("a");
        link.href = url;
        link.download = "group-send.txt";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      } else if (action === "preview") setPreview(await response.json());
      else {
        const page = await response.json();
        setRows(append ? [...rows, ...page.rows] : page.rows);
        setMore(page.more);
        if (!page.rows.length) setError("مشتری با این مشخصات پیدا نشد.");
      }
    } catch (e) {
      setPreview(null);
      setError(e instanceof Error ? e.message : "ارتباط با سامانه برقرار نشد.");
    } finally { setBusy(false); }
  }
  function dropdown(key: keyof typeof initial, label: string, options: Record<string,string>) {
    return <label><span className="atelier-label">{label}</span>
      <select className={input} value={f[key]} onChange={e => change(key, e.target.value)}>
        {Object.entries(options).map(([id,text]) => <option key={id} value={id}>{text}</option>)}
      </select></label>;
  }
  function search(key: keyof typeof initial, label: string) {
    return <label><span className="atelier-label">{label}</span>
      <input className={input} maxLength={160} value={f[key]} onChange={e => change(key, e.target.value)} /></label>;
  }
  return <AtelierModal title={title} onClose={close}>
    <fieldset dir="rtl" className="space-y-4" disabled={busy}>
      <p className="text-sm">تمام پرونده‌های آتلیه بررسی می‌شوند، حتی مشتریان بدون قرارداد.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {dropdown("category","گروه مشتریان",{ all:"همه",with:"دارای قرارداد",without:"بدون قرارداد",signed:"قرارداد تأییدشده",draft:"پیش‌قرارداد",cancelled:"قرارداد لغوشده",reservation:"دارای رزرو",visit:"دارای مراجعه روزانه" })}
        {dropdown("choice","انتخاب شماره",{ primary:"اول",secondary:"دوم",both:"هر دو" })}
        {dropdown("period","بازه زمانی",{ all:"همه تاریخ‌ها",month:"ماه جاری",previous:"ماه قبل",year:"سال جاری",custom:"بازه دلخواه" })}
        {f.period !== "all" && dropdown("basis","مبنای تاریخ",{ registration:"ثبت مشتری",...(!without && {contract:"قرارداد",event:"مراسم یا برنامه"}),reservation:"رزرو",visit:"مراجعه روزانه",last:"آخرین مراجعه" })}
        {f.period === "custom" && (["from","to"] as const).map(key =>
          <JalaliDatePicker key={key} label={key === "from" ? "از تاریخ" : "تا پایان روز"} value={parseJalaliString(f[key])}
            onChange={(_,value) => change(key,value)} />)}
        {search("name","نام مشتری")}{search("phone","شماره تماس")}
        {!without && <>{search("event","نوع پروژه یا مراسم")}{search("service","نام خدمت")}{search("pack","نام پکیج")}</>}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={manual} onChange={e => { setManual(e.target.checked); setPreview(null); }} />
        انتخاب دستی از نتایج فیلترها
      </label>
      {manual && <div className="space-y-2 text-sm">
        <button type="button" className={secondary} onClick={() => run("select")}>نمایش مشتریان</button>
        <span> انتخاب شده‌ {selected.length.toLocaleString("fa-IR")} نفر</span>
        <div className="max-h-44 overflow-auto">{rows.map(c => <label key={c.id} className="flex gap-2 py-1">
          <input type="checkbox" checked={selected.includes(c.id)} onChange={e => {
            setSelected(e.target.checked ? [...selected,c.id] : selected.filter(id => id !== c.id));
            setPreview(null);
          }} />{c.name} · {c.code}</label>)}</div>
        {more && <button type="button" className={secondary} onClick={() => run("select",true)}>نمایش بیشتر</button>}
      </div>}
      {preview && <dl className="atelier-panel grid grid-cols-2 gap-3 p-3 text-center sm:grid-cols-5" aria-live="polite">
        {(Object.keys(metrics) as (keyof typeof metrics)[]).map(k => <div key={k}>
          <dt className="text-xs">{metrics[k]}</dt><dd className="font-bold">{preview.counts[k].toLocaleString("fa-IR")}</dd>
        </div>)}</dl>}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={secondary} type="button" disabled={manual && !selected.length} onClick={() => run("preview")}>{busy ? "در حال بررسی…" : "پیش‌نمایش"}</button>
        {!!preview?.counts.exported && <button className="atelier-button" type="button" onClick={() => run("download")}>دانلود فایل متنی</button>}
      </div>
    </fieldset>
  </AtelierModal>;
}
