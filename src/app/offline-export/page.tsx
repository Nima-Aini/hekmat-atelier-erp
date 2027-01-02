"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { modules, type Module } from "@/lib/offlineFields";
import { toJalaliDate } from "@/lib/dateUtils";

export default function OfflineExport() {
  const [latest, setLatest] = useState(""),
    [downloads, setDownloads] = useState<{ edition: string; url: string; sha256?: string }[]>(
      [],
    );
  const [available, setAvailable] = useState<Module[]>([]),
    [selected, setSelected] = useState<Module[]>([]);
  const [password, setPassword] = useState(""),
    [again, setAgain] = useState(""),
    [archive, setArchive] = useState(false),
    [documentMode, setDocumentMode] = useState<"none" | "pdf" | "structured">("none");
  const [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [name, setName] = useState("");
  const [serials, setSerials] = useState("");
  const canInclude = archive && selected.includes("finance");
  const canStructure = selected.includes("contracts") && selected.includes("finance");
  useEffect(() => {
    const ctrl = new AbortController();
    fetch("/api/atelier/offline", { cache: "no-store", signal: ctrl.signal })
      .then(async (r) => {
        const b = await r.json();
        if (!r.ok) throw Error(b.message);
        setName(b.atelierName + " • " + b.userName);
        setAvailable(b.modules);
        setLatest(b.latest || "");
        setDownloads(b.downloads);
        setSelected(b.modules);
        setArchive(b.pdfs);
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setNotice(e.message);
      });
    return () => ctrl.abort();
  }, []);
  async function download() {
    if (password !== again) {
      setNotice("تکرار رمز یکسان نیست.");
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/atelier/offline", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          modules: selected,
          password,
          ...(serials ? { serials } : {}),
          pdfs: canInclude && documentMode === "pdf",
          ...(canStructure && documentMode === "structured" ? { structured: true } : {}),
        }),
      });
      if (!response.ok) throw Error((await response.json()).message);
      const url = URL.createObjectURL(await response.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download =
        response.headers
          .get("content-disposition")
          ?.match(/filename="([^"]+)"/)?.[1] || "atelier.hekmat";
      a.click();
      setLatest(response.headers.get("X-Exported-At") || "");
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      const coverageHeader = response.headers.get("X-Official-Document-Coverage");
      const coverage = coverageHeader ? JSON.parse(coverageHeader) as {
        included: number; missingSerial: number; missingSnapshot: number; missingTemplate: number;
      } : null;
      const documentNotice = !coverage ? "" : [
        coverage.included ? `${coverage.included} نسخهٔ رسمی در بسته قرار گرفت.` : "بسته هیچ نسخهٔ رسمی قابل چاپ ندارد.",
        coverage.missingSerial ? `${coverage.missingSerial} قرارداد شمارهٔ رسمی ندارد.` : "",
        coverage.missingSnapshot ? `دادهٔ ثبت‌شدهٔ ${coverage.missingSnapshot} نسخهٔ رسمی موجود نیست.` : "",
        coverage.missingTemplate ? `قالب ${coverage.missingTemplate} نسخهٔ رسمی در دسترس نیست.` : "",
      ].filter(Boolean).join(" ");
      setNotice(
        "خروجی " +
          toJalaliDate(response.headers.get("X-Exported-At"), {
            showTime: true,
          }) +
          " آماده شد. " + (documentNotice ? documentNotice + " " : "") +
          "در برنامه ویندوز «انتخاب بسته» را بزنید و رمز همین خروجی را وارد کنید.",
      );
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "دریافت بسته کامل نشد.",
      );
    } finally {
      setBusy(false);
      setPassword("");
      setAgain("");
    }
  }
  return (
    <main dir="rtl" className="mx-auto max-w-2xl space-y-5 p-6">
      <Link href="/dashboard">بازگشت به داشبورد</Link>
      <h1 className="text-2xl font-bold">نسخه ویندوز</h1>
      <div className="atelier-panel space-y-3 p-5">
        <b>{name}</b>
        <p>
          آخرین خروجی شما •{" "}
          {latest ? toJalaliDate(latest, { showTime: true }) : "ثبت نشده"}
        </p>
        <p>
          حکمت آتلیه برای مشاهدهٔ آفلاین اطلاعات روی Windows 10 و 11 نسخهٔ ۶۴ بیتی
          است. نسخهٔ قدیمی Windows 7 SP1 آزمایشی است و برای داده‌های حساس به
          تأیید مدیر نیاز دارد.
        </p>
        {downloads.length ? (
          downloads.map((d) => (
            <div key={d.edition}>
            <a
              className="block underline"
              href={d.url}
              rel="noreferrer"
            >
              دریافت نسخهٔ تأییدشدهٔ {d.edition}
            </a>
            {d.sha256 && <code dir="ltr" className="block break-all">SHA-256 {d.sha256}</code>}
            </div>
          ))
        ) : (
          available.length > 0 && <small>هنوز نصاب تأییدشده‌ای برای دانلود ثبت نشده است.</small>
        )}
        <p>
          نصب را انجام دهید و برنامهٔ حکمت را از روی دسکتاپ باز کنید. فایل اطلاعات را از همین صفحه بگیرید.
          در برنامه «انتخاب بسته» را بزنید و رمز بسته را وارد کنید. برای باز کردن برنامه یک رمز محلی جداگانه بسازید.
          دفعهٔ بعد «به‌روزرسانی اطلاعات» را انتخاب کنید. تغییرات سایت فقط با دریافت بستهٔ جدید دیده می‌شوند.
        </p>
      </div>
      <p>
        بخش‌های مورد نیاز را انتخاب کنید. برای بسته یک رمز مستقل بسازید و آن را
        جداگانه نگه دارید.
      </p>
      {available.length > 0 && (
        <form
          className="atelier-panel space-y-4 p-5"
          onSubmit={(e) => {
            e.preventDefault();
            void download();
          }}
        >
          <label className="block">
            بازهٔ سریال رسمی (اختیاری)
            <input
              dir="ltr"
              className="block rounded border bg-transparent p-2"
              placeholder="1101-1105"
              pattern="[0-9]{4}[-][0-9]{4}"
              value={serials}
              disabled={busy}
              onChange={(e) =>
                setSerials(
                  e.target.value.replace(/[۰-۹]/g, (c) =>
                    String(c.charCodeAt(0) - 1776),
                  ),
                )
              }
            />
          </label>
          <p>
            برای بستهٔ کوچک‌تر، بازه را با دو شمارهٔ چهاررقمی وارد کنید و فقط
            قراردادها و در صورت نیاز مشتریان و مالی را انتخاب کنید. فقط
            پرونده‌های رسمی مجاز همین بازه و اطلاعات وابسته صادر می‌شوند. در
            برنامه می‌توانید بازه‌ها را جدا نگه دارید. تغییر دسترسی یا بخش‌ها
            می‌تواند بایگانی‌های قبلی را حذف کند. نسخه‌های خارج از برنامه از راه
            دور قابل لغو نیستند.
          </p>
          <fieldset disabled={busy} className="grid grid-cols-2 gap-3">
            <legend className="mb-3">بخش‌های بسته</legend>
            {available.map((k) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={selected.includes(k)}
                  onChange={e => {
                    if (!e.target.checked && (k === "finance" || (k === "contracts" && documentMode === "structured"))) {
                      setDocumentMode("none");
                    }
                    setSelected(e.target.checked ? [...selected, k] : selected.filter(v => v !== k));
                  }}
                />{" "}
                {modules[k]}
              </label>
            ))}
          </fieldset>
          {(canInclude || canStructure) && <fieldset disabled={busy} className="space-y-2">
            <legend>سند رسمی همراه بسته</legend>
            <label className="block"><input type="radio" name="documentMode" checked={documentMode === "none"} onChange={() => setDocumentMode("none")} /> بدون سند رسمی</label>
            {canInclude && <label className="block"><input type="radio" name="documentMode" checked={documentMode === "pdf"} onChange={() => setDocumentMode("pdf")} /> PDFهای صادرشده و مجاز موجود در بایگانی</label>}
            {canStructure && <label className="block"><input type="radio" name="documentMode" checked={documentMode === "structured"} onChange={() => setDocumentMode("structured")} /> نسخه‌های رسمی قابل چاپ در خوانندهٔ جدید ویندوز</label>}
          </fieldset>}
          <label className="block">
            رمز جدید بسته (حداقل ۱۲ نویسه)
            <input
              required
              autoComplete="new-password"
              type="password"
              minLength={12}
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="block w-full"
            />
          </label>
          <label className="block">
            تکرار رمز بسته
            <input
              required
              autoComplete="new-password"
              type="password"
              value={again}
              onChange={(e) => setAgain(e.target.value)}
              className="block w-full"
            />
          </label>
          <button
            disabled={busy || !selected.length}
            className="rounded-lg bg-red-800 px-5 py-2 text-white disabled:opacity-50"
          >
            {busy ? "در حال ساخت بسته…" : "دریافت اطلاعات برای نسخه ویندوز"}
          </button>
        </form>
      )}
      <p role="status">{notice}</p>
      <p>
        لغو دسترسی کاربر در سایت، اطلاعاتی را که قبلاً روی دستگاه آفلاین ذخیره
        شده‌اند از راه دور حذف نمی‌کند.
      </p>
    </main>
  );
}
