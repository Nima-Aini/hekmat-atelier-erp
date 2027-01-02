import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Camera,
  Gauge,
  FileSignature,
  UsersRound,
  UserRound,
  CalendarDays,
  WalletCards,
  Clock,
  LockKeyhole,
  FileDown,
  Settings,
  Package,
  ClipboardCheck,
  Bell,
  CameraIcon,
  ArrowRight,
  ChevronLeft,
  Printer,
  FolderOpen,
  ShieldCheck,
  Sun,
  Moon,
  Search,
} from "lucide-react";
import { isIssuedContractStatus } from "@/lib/officialContract";
import { CalendarMonthGrid } from "@/components/atelier/CalendarMonthGrid";
import {
  OverviewCard,
  MetricCard,
} from "@/components/atelier/OverviewUi";
import {
  toJalaliDate,
  toBusinessGregorianDateString,
  gregorianToJalali,
  parseReportDateParam,
  toPersianDigits as fa,
  toLatinDigits,
} from "@/lib/dateUtils";
import { atelierLabel } from "@/lib/atelierLabels";
import { applyAppearance } from "@/lib/appearance";
import { modules } from "@/lib/offlineFields";
import { formatOfflineMoney, totalOfflineMoney } from "./offline-money.mjs";
const Document = React.lazy(() =>
  import("./document.jsx").then((m) => ({ default: m.Document })),
);
const api = window.viewer;
const names = {
  dashboard: "داشبورد",
  ...modules,
  finance: "مالی و گزارش‌ها",
  settings: "تنظیمات دستگاه",
  import: "به‌روزرسانی اطلاعات",
};
const labels = {
  title: "عنوان",
  mobile: "شماره همراه",
  phone: "تلفن",
  address: "نشانی",
  city: "شهر",
  date: "تاریخ",
  end: "پایان",
  program: "زمان برنامه",
  delivery: "تاریخ تحویل",
  status: "وضعیت",
  customer: "مشتری",
  location: "محل",
  person: "نام مشتری",
  serial: "شماره رسمی",
  services: "خدمات و پکیج",
  notes: "یادداشت",
  role: "سمت",
  category: "دسته",
  kind: "نوع",
  amount: "مبلغ",
  paid: "پرداخت‌شده",
  balance: "مانده",
  deposit: "بیعانه",
  discount: "تخفیف",
  method: "روش پرداخت",
};
const enumNames = {
  operational_alert: "یادآوری برنامه",
  draft: "پیش‌نویس",
  signed: "تأییدشده",
  in_progress: "در حال اجرا",
  completed: "تکمیل‌شده",
  scheduled: "برنامه‌ریزی‌شده",
  active: "فعال",
  issued: "صادرشده",
  contract: "قرارداد",
  invoice: "صورتحساب",
  installment: "قسط",
  payment: "دریافت",
  outflow: "پرداخت",
  expense: "هزینه",
  due_soon: "نزدیک سررسید",
  reserved: "رزرو شده",
  shoot_reminder: "یادآوری عکاسی",
  installment_due: "سررسید قسط",
  photo_selection: "انتخاب عکس",
  ready_for_pickup: "آمادهٔ تحویل",
  equipment_alert: "هشدار تجهیزات",
};
const icons = {
  dashboard: Gauge,
  contracts: FileSignature,
  customers: UsersRound,
  calendar: CalendarDays,
  reservations: CalendarDays,
  finance: WalletCards,
  personnel: UserRound,
  equipment: CameraIcon,
  bookings: Package,
  services: Package,
  visits: ClipboardCheck,
  reminders: Bell,
  settings: Settings,
  import: FileDown,
};
const warning =
  "اطلاعات این برنامه مربوط به زمان آخرین خروجی از سایت است. تغییرات بعدی تا زمان وارد کردن بسته جدید نمایش داده نمی‌شوند.";
const revoke =
  "لغو دسترسی کاربر در سایت، اطلاعاتی را که قبلاً روی دستگاه آفلاین ذخیره شده‌اند از راه دور حذف نمی‌کند.";
const colors = ["#b91c1c", "#245eab", "#16715e", "#81489e"];
const when = (v) => toJalaliDate(v, { showTime: true });
const normalize = (s) =>
  toLatinDigits(String(s))
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[\s‌]/g, "")
    .toLowerCase();
function format(k, v) {
  if (v == null || v === "") return "—";
  if (["amount", "balance", "deposit", "discount", "paid"].includes(k))
    return formatOfflineMoney(v);
  if (["date", "end", "program", "delivery"].includes(k)) return when(v);
  if (["role", "status", "method", "category", "kind"].includes(k))
    return enumNames[v] || atelierLabel(v);
  return fa(v);
}
function Brand() {
  return (
    <div className="brand">
      <span>
        <Camera size={23} />
      </span>
      <div>
        <strong>حکمت آتلیه</strong>
        <small>مدیریت یکپارچه آتلیه</small>
      </div>
    </div>
  );
}
function Gate({ mode, onDone, cancel }) {
  const [file, setFile] = useState(""),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false);
  const importing = mode !== "unlock",
    first = mode === "first";
  async function submit(e) {
    e.preventDefault();
    const inputs = new FormData(e.currentTarget);
    if (first && inputs.get("local") !== inputs.get("again")) {
      setError("تکرار رمز محلی یکسان نیست.");
      return;
    }
    setPending(true);
    setError("");
    try {
      const next = importing
        ? await api.import(
            inputs.get("package"),
            inputs.get("local") || "",
            inputs.has("keep"),
            inputs.get("label") || "",
          )
        : await api.unlock(inputs.get("local"));
      if (next) onDone(next, importing);
    } catch (err) {
      setError(err.message);
    } finally {
      setPending(false);
    }
  }
  function password(name, text) {
    return (
      <label>
        {text}
        <input
          required
          type="password"
          dir="ltr"
          autoComplete="new-password"
          minLength={12}
          maxLength={256}
          name={name}
        />
      </label>
    );
  }
  return (
    <div className="gate">
      <form onSubmit={submit} className="overview-card">
        <Brand />
        <h1>
          {first
            ? "خوش آمدید"
            : importing
              ? "به‌روزرسانی اطلاعات"
              : "قفل برنامه"}
        </h1>
        <p>
          {first
            ? "برای مشاهدهٔ اطلاعات بدون اینترنت، از منوی «نسخه ویندوز» در سایت، بستهٔ آتلیه را دریافت کنید."
            : importing
              ? "در صورت تغییر دسترسی یا بخش‌های انتخابی، همهٔ بایگانی‌های قبلی از برنامه حذف می‌شوند. بدون تیک زیر فقط بایگانی انتخابی جایگزین می‌شود."
              : "برای مشاهدهٔ اطلاعات ذخیره‌شده، رمز محلی این دستگاه را وارد کنید."}
        </p>
        {importing && (
          <>
            <button
              type="button"
              className="pick"
              onClick={async () => {
                try {
                  setFile((await api.choose()) || "");
                } catch (err) {
                  setError(err.message);
                }
              }}
            >
              <FolderOpen size={19} />
              {file || "انتخاب بستهٔ .hekmat"}
            </button>
            <label>
              نام بایگانی (اختیاری)
              <input name="label" maxLength={60} />
            </label>
            {!first && (
              <label>
                <input type="checkbox" name="keep" /> نگهداری بایگانی قبلی و
                افزودن جداگانه
              </label>
            )}
            {password("package", "رمز بسته")}
          </>
        )}
        {mode !== "replace" &&
          password(
            "local",
            first ? "رمز محلی جدید، حداقل ۱۲ نویسه" : "رمز محلی",
          )}
        {first && password("again", "تکرار رمز محلی")}
        {error && <p role="alert">{error}</p>}
        <button
          type="submit"
          className="primary"
          disabled={pending || (importing && !file)}
        >
          {pending
            ? "در حال بررسی…"
            : importing
              ? "وارد کردن بسته"
              : "باز کردن برنامه"}
        </button>
        {cancel && (
          <button type="button" disabled={pending} onClick={cancel}>
            بازگشت
          </button>
        )}
        <small>
          <ShieldCheck size={16} />
          نسخه آفلاین — فقط مشاهده
        </small>
        <p className="hint">
          {warning}
          <br />
          {revoke}
        </p>
      </form>
    </div>
  );
}
function Calendar({ rows, stamp, open, compact }) {
  const [month, setMonth] = useState(() => gregorianToJalali(stamp)),
    [chosen, setChosen] = useState(toBusinessGregorianDateString(stamp));
  const days = useMemo(() => {
    const map = new Map();
    for (const row of rows) {
      const date = toBusinessGregorianDateString(row.date);
      if (!map.has(date)) map.set(date, { date, count: 0, contracts: [] });
      const d = map.get(date);
      d.count++;
      d.contracts.push(row);
    }
    return [...map.values()];
  }, [rows]);
  const selected = days.find((d) => d.date === chosen);
  return (
    <div className="cal">
      <CalendarMonthGrid
        compact={compact}
        view={month}
        onViewChange={setMonth}
        days={days}
        selectedDate={chosen}
        onSelect={(day) => setChosen(day.date)}
      />
      <div className="daylist">
        <b>{toJalaliDate(chosen + "T12:00:00Z", { format: "words" })}</b>
        {selected ? (
          selected.contracts.map((row) => (
            <button key={row.id} onClick={() => open(row)}>
              {names[row.source]} · {fa(row.title)} · {when(row.date)}
            </button>
          ))
        ) : (
          <small>برنامه‌ای در این روز ثبت نشده است.</small>
        )}
      </div>
    </div>
  );
}
function Totals({ rows }) {
  return (
    <div className="totals">
      {[
        ["payment", "amount", "دریافتی"],
        ["outflow", "amount", "پرداختی"],
        ["invoice", "balance", "ماندهٔ صورتحساب‌ها"],
      ].map(([key, f, name]) => (
        <div key={key}>
          <small>{name}</small>
          <b>{totalOfflineMoney(rows, key, f)}</b>
        </div>
      ))}
    </div>
  );
}
function combinedDays(data) {
  return ["calendar", "reservations", "visits", "bookings"].flatMap((type) =>
    (data[type] || []).map((row) => ({ ...row, source: type })),
  );
}
function Dashboard({ snapshot: s, go, details }) {
  const d = s.data;
  const upcoming = ["calendar", "reservations", "reminders"]
    .flatMap((key) =>
      (d[key] || [])
        .filter(
          (r) => r.date >= s.time && !["cancelled", "done"].includes(r.status),
        )
        .map((r) => ({ key, r })),
    )
    .sort((a, b) => a.r.date.localeCompare(b.r.date))
    .slice(0, 7);
  return (
    <div className="overview-page space-y-5">
      <div className="metrics">
        {["customers", "contracts", "calendar", "reservations"]
          .filter((k) => d[k])
          .map((k, i) => (
            <MetricCard
              key={k}
              title={names[k]}
              icon={icons[k]}
              tone={["blue", "purple", "green", "amber"][i]}
              value={fa(d[k].length)}
              context={
                k === "contracts"
                  ? fa(d.contracts.filter((r) => r.status === "draft").length) +
                    " پیش‌نویس"
                  : "در آخرین خروجی"
              }
              onClick={() => go(k)}
            />
          ))}
      </div>
      {d.finance && s.reports && (
        <OverviewCard title="خلاصه مالی" icon={WalletCards}>
          <Totals rows={d.finance} />
        </OverviewCard>
      )}
      <div className={d.calendar ? "split" : ""}>
        <OverviewCard title="برنامه‌ها و یادآورها" icon={Clock}>
          {upcoming.length === 0 && (
            <p>برنامه‌ای پس از زمان خروجی در بسته موجود نیست.</p>
          )}
          {upcoming.map(({ key, r }) => (
            <button
              className="line"
              key={key + r.id}
              onClick={() => details(key, r)}
            >
              <span>
                <b>{enumNames[r.title] || r.title}</b>
                <small>
                  {names[key]} · {when(r.date)}
                </small>
              </span>
              <ChevronLeft size={16} />
            </button>
          ))}
        </OverviewCard>
        {d.calendar && (
          <Calendar
            rows={combinedDays(d)}
            stamp={s.time}
            compact
            open={(r) => details(r.source, r)}
          />
        )}
      </div>
      <small>{warning}</small>
    </div>
  );
}
function Records({ section, rows, open, reports, customer }) {
  const [q, setQ] = useState(""),
    [from, setFrom] = useState(""),
    [to, setTo] = useState(""),
    [status, setStatus] = useState(""),
    [kind, setKind] = useState(""),
    [page, setPage] = useState(0);
  const start = parseReportDateParam(from),
    end = parseReportDateParam(to, true),
    invalid = !!(
      (from && !start) ||
      (to && !end) ||
      (start && end && start > end)
    );
  const decorated = useMemo(
    () =>
      rows
        .map((r) => ({
          ...r,
          ...(r.customerId && customer.has(r.customerId)
            ? { customer: customer.get(r.customerId) }
            : {}),
        }))
        .sort((a, b) => (b.date || "").localeCompare(a.date || "")),
    [rows, customer],
  );
  const index = useMemo(
    () =>
      new Map(
        decorated.map((r) => [
          r.id,
          Object.entries(r)
            .filter(([k]) => labels[k])
            .map(([k, v]) => normalize(format(k, v)))
            .join("|"),
        ]),
      ),
    [decorated],
  );
  const needle = normalize(q);
  const filtered = useMemo(
    () =>
      decorated.filter(
        (r) =>
          !invalid &&
          (!status || (section === "contracts" && status === "signed" ? isIssuedContractStatus(r.status ?? "") : status === r.status)) &&
          (!kind || kind === r.kind) &&
          (!start || Date.parse(r.date) >= +start) &&
          (!end || Date.parse(r.date) <= +end) &&
          (!needle || index.get(r.id).includes(needle)),
      ),
    [section, decorated, needle, index, start, end, invalid, status, kind],
  );
  const columns = [
    "title",
    "customer",
    "person",
    "mobile",
    "city",
    "date",
    "serial",
    "kind",
    "amount",
    "balance",
    "category",
    "role",
    "status",
  ].filter((k) => decorated.some((r) => r[k]));
  const size = 40;
  function options(key, value, change, all) {
    const opts = [...new Set(rows.map((r) => r[key]).filter(Boolean))];
    return (
      opts.length > 0 && (
        <select
          aria-label={labels[key]}
          value={value}
          onChange={(e) => change(e.target.value)}
        >
          <option value="">{all}</option>
          {opts.map((k) => (
            <option key={k} value={k}>
              {format(key, k)}
            </option>
          ))}
        </select>
      )
    );
  }
  return (
    <OverviewCard>
      {section === "contracts" && (
        <div className="contract-tabs" aria-label="وضعیت قرارداد">
          {["", "draft", "signed"].map((v) => (
            <button
              key={v}
              aria-pressed={status === v}
              onClick={() => {
                setStatus(v);
                setPage(0);
              }}
            >
              {v ? enumNames[v] : "همه قراردادها"} ·{" "}
              {fa(v ? rows.filter((r) => v === "signed" ? isIssuedContractStatus(r.status ?? "") : r.status === v).length : rows.length)}
            </button>
          ))}
        </div>
      )}
      <div className="filters" onChange={() => setPage(0)}>
        <label>
          <Search size={17} />
          <input
            aria-label="جست‌وجو"
            placeholder="جست‌وجو"
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        {section !== "contracts" &&
          options("status", status, setStatus, "همه وضعیت‌ها")}
        {options("kind", kind, setKind, "همه تراکنش‌ها")}
        {columns.includes("date") && (
          <>
            <input
              aria-label="از تاریخ"
              placeholder="از ۱۴۰۵/۰۱/۰۱"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
            <input
              aria-label="تا تاریخ"
              placeholder="تا ۱۴۰۵/۱۲/۲۹"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </>
        )}
      </div>
      {invalid && (
        <p role="alert">بازهٔ تاریخ را به شکل سال/ماه/روز وارد کنید.</p>
      )}
      {section === "finance" && reports && <Totals rows={filtered} />}
      <div className="tableWrap">
        <table>
          <thead>
            <tr>
              {columns.map((k) => (
                <th key={k}>{labels[k]}</th>
              ))}
              <th>جزئیات</th>
            </tr>
          </thead>
          <tbody>
            {filtered.slice(page * size, (page + 1) * size).map((r) => (
              <tr key={r.id} onClick={() => open(r)}>
                {columns.map((k) => (
                  <td key={k}>
                    {k === "status" ? (
                      <span className="status">{format(k, r[k])}</span>
                    ) : (
                      (k === "title" && enumNames[r[k]]) || format(k, r[k])
                    )}
                  </td>
                ))}
                <td>
                  <button aria-label={"مشاهدهٔ " + r.title}>
                    <ChevronLeft size={16} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!filtered.length && <p className="empty">موردی پیدا نشد.</p>}
      <div className="pagination">
        <small>{fa(filtered.length)} مورد</small>
        {filtered.length > size && (
          <>
            <button disabled={!page} onClick={() => setPage(page - 1)}>
              قبلی
            </button>
            <span>{fa(page + 1)}</span>
            <button
              disabled={(page + 1) * size >= filtered.length}
              onClick={() => setPage(page + 1)}
            >
              بعدی
            </button>
          </>
        )}
      </div>
    </OverviewCard>
  );
}
function Detail({ section: k, row: r, s, open, showPdf }) {
  const [printError, setPrintError] = useState(null);
  const contracts = (s.data.contracts || []).filter((c) =>
    k === "customers" ? c.customerId === r.id : c.id === (r.contractId || r.id),
  );
  const visits = (s.data.visits || []).filter(
    (v) => k === "customers" && v.customerId === r.id,
  );
  const related = (s.data.finance || []).filter(
    (f) => k !== "finance" && contracts.some((c) => c.id === f.contractId),
  );
  const customer = s.data.customers?.find((x) => x.id === r.customerId);
  const doc = s.pdfs.find(
    (d) =>
      d.id === r.id &&
      ((k === "contracts" && d.kind === "official") ||
        (k === "finance" && d.kind === "invoice")),
  );
  const officialRevisions = k === "contracts"
    ? (s.officialRevisions ?? []).filter(version => version.contractId === r.id)
    : [];
  const showOfficial = async version => {
    setPrintError(null);
    try { await api.openOfficial(version.contractId, version.revision); }
    catch { setPrintError(r.id); }
  };
  return (
    <div className="space-y-4">
      <OverviewCard title={fa(enumNames[r.title] || r.title)}>
        <dl>
          {Object.entries(r)
            .filter(
              ([key]) => labels[key] && key !== "title" && key !== "customer",
            )
            .map(([key, v]) => (
              <div key={key}>
                <dt>{labels[key]}</dt>
                <dd>{format(key, v)}</dd>
              </div>
            ))}
        </dl>
        {customer && (
          <button className="line" onClick={() => open("customers", customer)}>
            مشتری · {customer.title}
            <ChevronLeft size={16} />
          </button>
        )}
        {officialRevisions.length > 0 && <div className="space-y-2" aria-label="نسخه‌های رسمی قرارداد">
          {officialRevisions.map(version => <button key={version.revision} className="primary" onClick={() => void showOfficial(version)}>
            <Printer size={16} />
            {version.revision === "current" ? "مشاهده و چاپ نسخهٔ جاری" : "مشاهده و چاپ نسخهٔ تاریخی"} · {fa(version.serial)}
          </button>)}
          {printError === r.id && <p role="alert" className="hint">بازکردن نسخهٔ رسمی ممکن نشد.</p>}
        </div>}
        {doc ? (
          <button className="primary" onClick={() => showPdf(doc)}>
            <Printer size={16} />
            مشاهده و چاپ سند
          </button>
        ) : (
          k === "contracts" && !officialRevisions.length && (
            <p className="hint">
              فایل رسمی در این بسته موجود نیست. از سایت بسته‌ای شامل PDF صادرشدهٔ
              این قرارداد دریافت کنید.
            </p>
          )
        )}
      </OverviewCard>
      {k !== "contracts" && contracts.length > 0 && (
        <OverviewCard title="قراردادهای مرتبط">
          {contracts.map((c) => (
            <button
              key={c.id}
              className="line"
              onClick={() => open("contracts", c)}
            >
              {fa(c.title)} · {when(c.date)}
              <ChevronLeft size={16} />
            </button>
          ))}
        </OverviewCard>
      )}
      {visits.length > 0 && (
        <OverviewCard title="سابقهٔ مراجعه">
          {visits.map((v) => (
            <button
              key={v.id}
              className="line"
              onClick={() => open("visits", v)}
            >
              {v.title} · {when(v.date)}
            </button>
          ))}
        </OverviewCard>
      )}
      {related.length > 0 && (
        <OverviewCard title="سوابق مالی و اقساط">
          {related.map((f) => (
            <button
              className="line"
              key={f.id}
              onClick={() => open("finance", f)}
            >
              {format("kind", f.kind)} · {fa(f.title)} · {when(f.date)}
              <b>{formatOfflineMoney(f.amount)}</b>
            </button>
          ))}
        </OverviewCard>
      )}
    </div>
  );
}
function SettingsPanel({ p, change }) {
  return (
    <OverviewCard title="نمایش و حریم خصوصی">
      <div className="settings">
        <button
          onClick={() =>
            change({ ...p, theme: p.theme === "dark" ? "light" : "dark" })
          }
        >
          {p.theme === "dark" ? <Sun /> : <Moon />}فعال‌سازی تم{" "}
          {p.theme === "dark" ? "روشن" : "تیره"}
        </button>
        <div className="colors">
          رنگ اصلی{" "}
          {colors.map((accent, i) => (
            <button
              key={accent}
              aria-label={["زرشکی", "آبی", "سبز", "بنفش"][i]}
              aria-pressed={p.accent === accent}
              style={{ background: accent }}
              onClick={() => change({ ...p, accent })}
            />
          ))}
        </div>
        <label>
          قفل خودکار پس از{" "}
          <select
            value={p.minutes}
            onChange={(e) => change({ ...p, minutes: Number(e.target.value) })}
          >
            {[2, 5, 10, 15, 30].map((n) => (
              <option key={n} value={n}>
                {fa(n)} دقیقه
              </option>
            ))}
          </select>{" "}
          بی‌کاری
        </label>
        <p>{warning}</p>
        <p>{revoke}</p>
        <button className="danger" onClick={() => api.erase()}>
          پاک کردن اطلاعات آفلاین این حساب
        </button>
      </div>
    </OverviewCard>
  );
}
function App() {
  const [state, setState] = useState(null),
    [error, setError] = useState(""),
    [tab, setTab] = useState("dashboard"),
    [stack, setStack] = useState([]),
    [pdf, setPdf] = useState(null),
    [notice, setNotice] = useState("");
  const s = state?.snapshot;
  const customer = useMemo(
    () => new Map(s?.data.customers?.map((c) => [c.id, c.title])),
    [s],
  );
  useEffect(() => {
    api
      .state()
      .then(setState)
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    if (state) applyAppearance(state.prefs);
  }, [state]);
  useEffect(() => {
    function key(e) {
      if (e.key === "Escape" && !pdf && stack.length)
        setStack((prev) => prev.slice(0, -1));
      if (e.ctrlKey && e.key === "f") {
        const field = document.querySelector('input[type="search"]');
        if (field) {
          e.preventDefault();
          field.focus();
        }
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [pdf, stack.length]);
  const go = (k) => {
    setTab(k);
    setStack([]);
    setPdf(null);
    setNotice("");
    window.scrollTo(0, 0);
  };
  const done = (snapshot, imported) => {
    setState({ ...state, snapshot, exists: true });
    go("dashboard");
    if (imported) setNotice("بسته با موفقیت وارد شد.");
  };
  if (!state) return <p role="status">{error || "در حال آماده‌سازی…"}</p>;
  if (!s)
    return <Gate mode={state.exists ? "unlock" : "first"} onDone={done} />;
  const current = stack.at(-1),
    k = current?.section || tab;
  const details = (section, row) => {
    setStack([...stack, { section, row }]);
    window.scrollTo(0, 0);
  };
  const art =
    {
      contracts: "contracts-customers",
      customers: "contracts-customers",
      finance: "finance",
      calendar: "calendar-planning",
      reservations: "calendar-planning",
      dashboard: "dashboard",
      equipment: "equipment",
      personnel: "personnel",
      visits: "daily-visits",
    }[k] || "studio-console";
  const report = s.pdfs.find((x) => x.kind === "report");
  return (
    <div className="app-shell offline">
      <aside>
        <Brand />
        <nav>
          {[
            "dashboard",
            ...[
              "contracts",
              "visits",
              "reservations",
              "calendar",
              "customers",
              "personnel",
              "equipment",
              "bookings",
              "services",
              "finance",
              "reminders",
            ].filter((k) => s.scope.includes(k)),
            "import",
            "settings",
          ].map((key) => {
            const Icon = icons[key];
            return (
              <button
                key={key}
                aria-current={tab === key ? "page" : undefined}
                onClick={() => go(key)}
                aria-label={key === "import" ? "دریافت بستهٔ جدید" : names[key]}
              >
                <Icon size={17} />
                {names[key]}
              </button>
            );
          })}
        </nav>
        <button onClick={() => api.lock()}>
          <LockKeyhole size={17} />
          قفل برنامه
        </button>
      </aside>
      <header className="top">
        <div>
          <b>{s.atelierName}</b>
          <small>{s.userName}</small>
          {s.serials && (
            <strong>
              فقط سریال‌های <bdi dir="ltr">{fa(s.serials)}</bdi>
            </strong>
          )}
        </div>
        <span className="offlineBadge">
          <ShieldCheck size={16} />
          نسخه آفلاین — فقط مشاهده
        </span>
        <small>آخرین به‌روزرسانی اطلاعات · {when(s.time)}</small>
      </header>
      <main
        className="app-main"
        style={{ "--atelier-section-art": 'url("./' + art + '.jpg")' }}
      >
        <div>
          <div className="heading">
            <h1>{k === "dashboard" ? "سلام، " + s.userName : names[k]}</h1>
            {k === "dashboard" && (
              <>
                {s.archives.length > 0 && (
                  <label>
                    بایگانی فعال{" "}
                    <select
                      value={s.id}
                      onChange={async (e) => {
                        try {
                          done(await api.select(e.target.value), false);
                        } catch (err) {
                          setNotice(err.message);
                        }
                      }}
                    >
                      {s.archives.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label} · {when(a.time)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <p>مرور قراردادها، برنامه‌ها و اطلاعات مجاز {s.atelierName}</p>
                <button className="primary update" onClick={() => go("import")}>
                  <FileDown size={16} />
                  به‌روزرسانی اطلاعات
                </button>
              </>
            )}
            {notice && <p role="status">{notice}</p>}
            {current && (
              <button onClick={() => setStack(stack.slice(0, -1))}>
                <ArrowRight size={17} />
                بازگشت
              </button>
            )}
            {!current && tab === "finance" && report && (
              <button onClick={() => setPdf(report)}>گزارش بایگانی‌شده</button>
            )}
          </div>
          {current ? (
            <Detail
              section={k}
              row={current.row}
              s={s}
              open={details}
              showPdf={setPdf}
            />
          ) : tab === "dashboard" ? (
            <Dashboard snapshot={s} go={go} details={details} />
          ) : tab === "calendar" ? (
            <Calendar
              rows={combinedDays(s.data)}
              stamp={s.time}
              open={(r) => details(r.source || tab, r)}
            />
          ) : tab === "settings" ? (
            <SettingsPanel
              p={state.prefs}
              change={async (p) => {
                try {
                  setState({ ...state, prefs: await api.prefs(p) });
                } catch (e) {
                  setNotice(e.message);
                }
              }}
            />
          ) : tab === "import" ? (
            <Gate mode="replace" onDone={done} cancel={() => go("dashboard")} />
          ) : (
            <Records
              key={tab}
              section={tab}
              rows={s.data[tab]}
              open={(r) => details(r.source || tab, r)}
              customer={customer}
              reports={s.reports}
            />
          )}
        </div>
      </main>
      {pdf && (
        <React.Suspense fallback={<p role="status">در حال بارگذاری سند…</p>}>
          <Document doc={pdf} close={() => setPdf(null)} />
        </React.Suspense>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
