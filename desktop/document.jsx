import React, { useEffect, useRef, useState } from "react";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import { toPersianDigits as fa } from "@/lib/dateUtils";
GlobalWorkerOptions.workerSrc = new URL("./pdf.worker.mjs", location.href).href;
export function Document({ doc, close }) {
  const host = useRef(null);
  const [pages, setPages] = useState([]),
    [page, setPage] = useState(0),
    [zoom, setZoom] = useState(0.65),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let stopped = false,
      task;
    async function render() {
      const bytes = await window.viewer.pdf(doc.kind, doc.id);
      if (stopped) return;
      task = getDocument({
        data: new Uint8Array(bytes),
        isEvalSupported: false,
        useWasm: false,
        enableXfa: false,
        disableAutoFetch: true,
        disableStream: true,
        disableRange: true,
        maxImageSize: 24000000,
        stopAtErrors: true,
        standardFontDataUrl: new URL("./fonts/", location.href).href,
        cMapUrl: new URL("./cmaps/", location.href).href,
        cMapPacked: true,
      });
      const pdf = await task.promise;
      if (pdf.numPages > 16 || (doc.kind === "official" && pdf.numPages !== 2))
        throw Error();
      const dimensions = [];
      let area = 0;
      for (let i = 1; i <= pdf.numPages; i++) {
        const p = await pdf.getPage(i),
          size = p.getViewport({ scale: 1 });
        const w = (size.width * 25.4) / 72,
          h = (size.height * 25.4) / 72;
        if (![w, h].every((n) => Number.isFinite(n) && n >= 40 && n <= 600))
          throw Error();
        if (
          doc.kind === "official" &&
          (Math.abs(Math.min(w, h) - 297) > 1.5 ||
            Math.abs(Math.max(w, h) - 420) > 1.5)
        )
          throw Error();
        const scale = doc.kind === "official" ? 3.33 : 2;
        const viewport = p.getViewport({ scale });
        if ((area += viewport.width * viewport.height) > 38000000)
          throw Error();
        if (stopped) return;
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        canvas.style.width = w + "mm";
        canvas.style.height = h + "mm";
        canvas.className = "inactive";
        host.current.appendChild(canvas);
        await p.render({ canvas, viewport, intent: "print" }).promise;
        dimensions.push({ width: w, height: h });
      }
      if (!stopped) setPages(dimensions);
    }
    render().catch(() => {
      if (!stopped)
        setError(
          "سند قابل نمایش نیست. تعداد صفحه، ابعاد و سلامت فایل را بررسی کنید.",
        );
    });
    return () => {
      stopped = true;
      task?.destroy();
    };
  }, [doc]);
  useEffect(() => {
    Array.from(host.current.children).forEach((canvas, i) => {
      canvas.classList.toggle("inactive", i !== page);
    });
  }, [page, pages]);
  async function print() {
    setBusy(true);
    setError("");
    try {
      const { width, height } = pages[0];
      if (
        !pages.every(
          (p) =>
            Math.abs(p.width - width) < 1.5 &&
            Math.abs(p.height - height) < 1.5,
        )
      )
        throw Error();
      const ok = await window.viewer.print(doc.kind, doc.id, width, height);
      if (!ok) setError("چاپ لغو شد یا چاپگر آماده نیست.");
    } catch {
      setError("چاپ این سند با ابعاد فعلی ممکن نیست.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="document" role="dialog" aria-label="نمایش سند">
      <div className="tools">
        <button onClick={close} disabled={busy}>
          بازگشت
        </button>
        <button disabled={!page} onClick={() => setPage(page - 1)}>
          قبلی
        </button>
        <span>
          {pages.length ? fa(page + 1 + " از " + pages.length) : "در حال بررسی"}
        </span>
        <button
          disabled={page + 1 >= pages.length}
          onClick={() => setPage(page + 1)}
        >
          بعدی
        </button>
        <button onClick={() => setZoom(Math.min(2, zoom + 0.1))}>
          بزرگ‌تر
        </button>
        <span>{fa(Math.round(100 * zoom))}٪</span>
        <button onClick={() => setZoom(Math.max(0.25, zoom - 0.1))}>
          کوچک‌تر
        </button>
        <button
          className="primary"
          disabled={!pages.length || busy}
          onClick={print}
        >
          چاپ
        </button>
        <small>
          {doc.kind === "official" ? "کاغذ A3، " : ""}اندازهٔ واقعی ۱۰۰٪، بدون
          تطبیق با صفحه
        </small>
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="paper" ref={host} style={{ "--zoom": zoom }} />
    </div>
  );
}
