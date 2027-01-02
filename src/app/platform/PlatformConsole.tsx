"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";

import type { LiveAtelier, LiveStatus, RuntimeGeminiState } from "@/lib/atelierLiveProvision";

type ProvisionRequest = LiveAtelier | { id: string; label: string; status: "prepared" | "attention" | "pending"; error?: undefined };
const statuses: Record<ProvisionRequest["status"], string> = {
  pending: "در انتظار آماده‌سازی", prepared: "پایگاه داده آماده است", attention: "نیازمند بررسی مدیر سیستم",
  REQUESTED: "درخواست ثبت شد", PROVISIONING: "در حال آماده‌سازی پایگاه داده", DATABASE_READY: "آمادهٔ ثبت مدیر اولیه",
  MANAGER_READY: "مدیر اولیه ثبت شد", STARTING: "در حال اجرای برنامه", VERIFYING: "در حال بررسی آمادگی",
  ACTIVE: "فعال", FAILED: "راه‌اندازی ناموفق", SUSPENDED: "تعلیق‌شده",
};

const geminiLabels: Record<RuntimeGeminiState, string> = {
  not_configured: "تنظیم نشده",
  unverified: "تنظیم شده، اتصال بررسی نشده",
  connected: "آخرین اتصال موفق",
  authentication_failed: "رد احراز هویت",
  temporarily_unavailable: "خطا در اتصال",
  runtime_unavailable: "وضعیت اجرا در دسترس نیست",
};

type Workspace = { id: string; label: string; legacy?: true };
type Account = { id: string; username: string; name: string; status: string; role: string | null; lastLoginAt: string | null };

async function request(path: string, method = "GET", data?: object) {
  const res = await fetch("/api/platform/" + path, { method, cache: "no-store", ...(data ? {
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  } : {}) });
  const payload = await res.json();
  if (!res.ok) throw new Error(payload.error || "ارتباط با پنل مرکزی انجام نشد.");
  return payload;
}

const field = "atelier-input w-full";
const input = (data: FormData, key: string) => String(data.get(key) || "");

export default function PlatformConsole() {
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
  const [workspace, setWorkspace] = useState("");
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [localProvision, setLocalProvision] = useState(false);
  const [liveProvision, setLiveProvision] = useState(false);
  const [requests, setRequests] = useState<ProvisionRequest[]>([]);
  const [history, setHistory] = useState<{ id: string; events: Array<{ status: LiveStatus; at: string }> } | null>(null);
  const [more, setMore] = useState(false);
  const [editing, setEditing] = useState<Account | null>(null);
  const [busy, setBusy] = useState(false);
  const [alert, setAlert] = useState("");
  const [notice, setNotice] = useState("");
  const sequence = useRef(0);

  useEffect(() => {
    let mounted = true;
    request("session").then(async (r) => {
      if (!mounted) return;
      setWorkspaces(r.workspaces); setLocalProvision(Boolean(r.localProvisionEnabled));
      setLiveProvision(Boolean(r.liveProvisionEnabled));
      if (r.localProvisionEnabled || r.liveProvisionEnabled) {
        const list = await request("provision-requests");
        if (mounted) setRequests(list.requests);
      }
    }).catch(() => undefined);
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (!workspaces || !liveProvision) return;
    let active = true;
    const timer = setInterval(() => {
      void request("provision-requests").then(r => { if (active) setRequests(r.requests); }).catch(() => undefined);
    }, 3500);
    return () => { active = false; clearInterval(timer); };
  }, [liveProvision, workspaces]);

  const listedWorkspaces = [
    ...(workspaces ?? []),
    ...requests.filter(item => liveProvision && !["REQUESTED", "PROVISIONING", "FAILED"].includes(item.status)),
  ];
  const legacy = workspaces?.find(item => item.id === workspace)?.legacy === true;
  const url = (id: string) => "accounts?atelier=" + encodeURIComponent(id);

  async function load(id: string) {
    const attempt = ++sequence.current;
    setAccounts(null); setMore(false);
    if (!id) return;
    try {
      const r = await request(url(id));
      if (sequence.current === attempt) { setAccounts(r.accounts); setMore(r.more); }
    } catch (e) { if (sequence.current === attempt) setAlert((e as Error).message); }
  }

  async function action(e: FormEvent<HTMLFormElement>, work: (data: FormData) => Promise<void>) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    const data = new FormData(form);
    const sensitive = form.elements.namedItem("password");
    if (sensitive instanceof HTMLInputElement) sensitive.value = "";
    setBusy(true); setAlert(""); setNotice("");
    try { await work(data); }
    catch (error) { setAlert((error as Error).message); }
    finally { setBusy(false); }
  }

  return <main dir="rtl" className="mx-auto max-w-5xl space-y-5 p-4 sm:p-8">
    <h1 className="text-xl font-black">مدیریت مرکزی آتلیه‌ها</h1>
    {alert && <p role="alert" className="atelier-panel p-3">{alert}</p>}
    {notice && <p role="status" className="atelier-panel p-3">{notice}</p>}
    {workspaces === null ? <form className="atelier-panel max-w-sm space-y-3 p-4" onSubmit={(e) => void action(e, async (d) => {
        await request("session", "POST", { username: input(d, "username"), password: input(d, "password") });
        const current = await request("session");
        setWorkspaces(current.workspaces); setLocalProvision(Boolean(current.localProvisionEnabled));
        setLiveProvision(Boolean(current.liveProvisionEnabled));
        if (current.localProvisionEnabled || current.liveProvisionEnabled) setRequests((await request("provision-requests")).requests);
      })}>
      <label className="block">نام کاربری مدیر مرکزی<input required name="username" autoComplete="username" className={field} /></label>
      <label className="block">رمز عبور<input required name="password" type="password" autoComplete="current-password" className={field} /></label>
      <button disabled={busy} className="atelier-button">ورود به پنل مرکزی</button>
    </form> : <>
      <div className="atelier-panel flex flex-wrap items-end justify-between gap-3 p-4">
        <label>آتلیه <select className={field} value={workspace} disabled={busy} onChange={(e) => {
          const id = e.currentTarget.value; setWorkspace(id); setEditing(null); setAlert(""); setNotice(""); void load(id);
        }}>
          <option value="">انتخاب کنید</option>
          {listedWorkspaces.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}
        </select></label>
        <form onSubmit={(e) => void action(e, async () => { await request("session", "DELETE"); sequence.current++; setWorkspaces(null); setWorkspace(""); setAccounts(null); setEditing(null); setHistory(null); setRequests([]); })}>
          <button disabled={busy} className="atelier-button-secondary">خروج</button>
        </form>
      </div>
      {(localProvision || liveProvision) && <section className="atelier-panel space-y-3 p-4">
        <h2 className="font-bold">درخواست ساخت آتلیهٔ خالی</h2>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void action(e, async (d) => {
          await request("provision-requests", "POST", { id: input(d, "id"), label: input(d, "label") });
          setRequests((await request("provision-requests")).requests);
          setNotice("درخواست ثبت شد. پس از آماده‌سازی می‌توان حساب مدیر را ساخت.");
        })}>
          <label>نام آتلیه<input name="label" required maxLength={100} className={field} /></label>
          <label>شناسهٔ لاتین<input name="id" required pattern="[a-z][a-z0-9-]{1,39}" dir="ltr" className={field} /></label>
          <button disabled={busy} className="atelier-button">ثبت درخواست ساخت</button>
        </form>
        <button type="button" disabled={busy} className="atelier-button-secondary" onClick={() => {
          void Promise.all([request("provision-requests"),request("session")]).then(([r,s]) => {setRequests(r.requests);setWorkspaces(s.workspaces);}).catch(e => setAlert((e as Error).message));
        }}>تازه‌سازی وضعیت</button>
        {requests.length > 0 && <ul className="space-y-3">{requests.map(req => {
          const operation = { ACTIVE: "suspend", SUSPENDED: "activate", FAILED: "retry" }[req.status as "ACTIVE" | "SUSPENDED" | "FAILED"];
          return <li key={req.id} className="flex flex-wrap items-center gap-2">
            <span>{req.label} · {statuses[req.status]}{req.error && " · " + req.error}</span>
            {liveProvision && "gemini" in req && req.gemini &&
              <span className="text-sm">Gemini · {geminiLabels[req.gemini]}</span>}
            {liveProvision && "desktop" in req && req.desktop && <span className="text-sm" role="status">
              نسخه ویندوز · {({preparing:"در حال آماده‌سازی",ready:"آماده استفاده",review:"نیازمند بررسی",off:"غیرفعال"})[req.desktop]}
            </span>}
            {liveProvision && req.status==="ACTIVE" && req.offlineAllowed!==undefined && <>
              {req.offlineReason && <small>{req.offlineReason}</small>}
              <button type="button" className="btn" onClick={()=>{
                const enable=!req.offlineAllowed;
                if(!window.confirm((enable?"فعال‌سازی":"قطع")+" خروجی ویندوز برای مدیر «"+req.label+"» ("+req.id+")؟"+(enable?"":" نسخه‌های قبلی روی رایانه باقی می‌مانند.")))return;
                void request("provision-requests","PATCH",{id:req.id,action:enable?"offline-enable":"offline-disable"})
                  .then(r=>{setRequests(items=>items.map(item=>item.id===req.id?r.request:item));
                    setAlert(enable?"مجوز ثبت شد. پس از بررسی خودکار، وضعیت را تازه‌سازی کنید.":"خروجی جدید غیرفعال شد.");})
                  .catch(e=>setAlert((e as Error).message));
              }}>{req.offlineAllowed?"قطع خروجی ویندوز":"فعال‌سازی خروجی ویندوز"}</button>
            </>}
            {liveProvision && req.status==="ACTIVE" && req.approval && <>
              <button type="button" className="atelier-button-secondary" disabled={busy} onClick={async()=>{
                setBusy(true);
                try {
                  const info=await request("provision-requests","PATCH",{id:req.id,action:"offline"});
                  if(info.issued){setNotice("تأیید قبلاً ثبت شده است.");return;}
                  const file=document.createElement("a");
                  file.href="data:application/json;charset=utf-8,"+encodeURIComponent(JSON.stringify(info));
                  file.download=info.atelier+".hreq";file.click();
                  setAlert("");setNotice("درخواست را در ابزار تأیید مالک باز کنید. سپس فایل تأیید را همین‌جا انتخاب کنید.");
                }catch(e){setAlert((e as Error).message)}finally{setBusy(false)}
              }}>دریافت درخواست تأیید مالک</button>
              <label className="atelier-button-secondary cursor-pointer">ثبت فایل تأیید
                <input type="file" accept=".hcert" className="sr-only" disabled={busy} onChange={async e=>{
                  const f=e.currentTarget.files?.[0];e.currentTarget.value="";
                  if(!f)return;
                  setBusy(true);
                  try{
                    if(f.size>2048||!f.name.endsWith(".hcert"))throw Error("فایل تأیید را انتخاب کنید.");
                    const item=JSON.parse(await f.text());
                    if(item.atelier!=="ws-"+req.id||typeof item.cert!=="string")throw Error("این فایل برای آتلیه انتخاب‌شده نیست.");
                    const reply=await request("provision-requests","PATCH",{id:req.id,action:"offline",cert:item.cert});
                    if(reply.issued){setAlert("");setNotice("تأیید شد. آماده‌سازی و پشتیبان‌گیری خودکار ادامه دارد.");}
                  }catch(e){setAlert((e as Error).message)}finally{setBusy(false)}
                }}/>
              </label>
            </>}
            {liveProvision && <button type="button" className="atelier-button-secondary" disabled={busy} onClick={() => {
              void request("provision-requests", "PATCH", { id: req.id, action: "audit" }).then(r => setHistory({ id: req.id, events: r.history })).catch(e => setAlert((e as Error).message));
            }}>سابقه</button>}
            {liveProvision && operation && <button type="button" className="atelier-button-secondary" disabled={busy} onClick={() => {
              setBusy(true); setAlert("");
              void request("provision-requests", "PATCH", { id: req.id, action: operation })
                .then(r => setRequests(current => current.map(item => item.id === req.id ? r.request : item)))
                .catch(e => setAlert((e as Error).message)).finally(() => setBusy(false));
            }}>{{ suspend: "تعلیق", activate: "فعال‌سازی", retry: "تلاش دوباره" }[operation]}</button>}
          </li>;
        })}</ul>}
        {history && <div>
          <h3 className="font-bold">سابقهٔ راه‌اندازی {requests.find(item => item.id === history.id)?.label}</h3>
          <ul>{history.events.map((ev, index) => <li key={index}>{statuses[ev.status]} · {new Date(ev.at).toLocaleString("fa-IR")}</li>)}</ul>
          <button type="button" className="atelier-button-secondary" onClick={() => setHistory(null)}>بستن سابقه</button>
        </div>}
      </section>}
      {workspace && accounts && <section className="atelier-panel space-y-3 p-4">
        <h2 className="font-bold">حساب‌های این آتلیه</h2>
        {more && <p>۵۰۰ حساب اول نمایش داده شده‌اند.</p>}
        {accounts.length ? <ul className="divide-y divide-zinc-700">
          {accounts.map((a) => <li className="flex flex-wrap items-center justify-between gap-2 py-2" key={a.id}>
            <span>{a.name} · <bdi dir="ltr">{legacy ? a.username : workspace + ":" + a.username}</bdi> · {a.role === "admin" ? "مدیر" : a.role || "بدون نقش"} · {a.status === "active" ? "فعال" : "غیرفعال"}</span>
            <button type="button" disabled={busy} className="atelier-button-secondary" onClick={() => { setEditing(a); setAlert(""); setNotice(""); }}>ویرایش حساب</button>
          </li>)}
        </ul> : legacy ? <p>حسابی برای نمایش وجود ندارد.</p> : <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void action(e, async (d) => {
          await request(url(workspace), "POST", { name: input(d, "name"), mobile: input(d, "mobile"), username: input(d, "username"), password: input(d, "password") });
          await load(workspace); setNotice("حساب مدیر اولیه ثبت شد.");
        })}>
          <h3 className="font-bold sm:col-span-2">ایجاد مدیر اولیه برای آتلیهٔ آماده</h3>
          <label>نام مدیر<input name="name" required maxLength={120} className={field} /></label>
          <label>شماره همراه<input name="mobile" required pattern="09[0-9]{9}" inputMode="tel" dir="ltr" className={field} /></label>
          <label>نام کاربری داخل آتلیه<input name="username" autoComplete="off" required maxLength={120} className={field} /><span className="text-xs">برای ورود، شناسهٔ <bdi>{workspace}:</bdi> پیش از نام کاربری قرار می‌گیرد.</span></label>
          <label>رمز اولیه<input name="password" type="password" autoComplete="new-password" minLength={12} required className={field} /></label>
          <button disabled={busy} className="atelier-button">ثبت مدیر اولیه</button>
        </form>}
      </section>}
      {workspace && editing && <form key={editing.id} className="atelier-panel grid gap-3 p-4 sm:grid-cols-2" onSubmit={(e) => void action(e, async (d) => {
        const name = input(d, "username"), status = input(d, "status"), role = input(d, "role"), password = input(d, "password");
        const patch = { ...(name !== editing.username ? { username: name } : {}), ...(status !== editing.status ? { status } : {}), ...(role && role !== editing.role ? { role } : {}), ...(password ? { password } : {}) };
        if (!Object.keys(patch).length) { setEditing(null); return; }
        await request(url(workspace) + "&account=" + encodeURIComponent(editing.id), "PATCH", patch);
        setEditing(null); await load(workspace); setNotice("حساب به‌روز شد.");
      })}>
        <h3 className="font-bold sm:col-span-2">ویرایش حساب {editing.name}</h3>
        <label>نام کاربری<input name="username" defaultValue={editing.username} required maxLength={120} className={field} /></label>
        <label>وضعیت<select name="status" defaultValue={editing.status} className={field}><option value="active">فعال</option><option value="inactive">غیرفعال</option></select></label>
        {!legacy && <label>نقش<select name="role" defaultValue={editing.role ?? ""} className={field}><option value="">نقش فعلی</option><option value="atelier_personnel">پرسنل آتلیه</option><option value="admin">مدیر</option></select></label>}
        <label>رمز جدید (اختیاری)<input name="password" type="password" autoComplete="new-password" minLength={12} className={field} /></label>
        <div className="flex gap-2"><button disabled={busy} className="atelier-button">ذخیره</button><button type="button" className="atelier-button-secondary" onClick={() => setEditing(null)}>انصراف</button></div>
      </form>}
      <p className="text-sm">ایجاد حساب کارکنان همچنان از پنل خود آتلیه انجام می‌شود.</p>
    </>}
  </main>;
}
