"use client";

import { useId, useRef, useState, type FormEvent } from "react";

const fields = [
  { name: "currentPassword", label: "رمز عبور فعلی", autocomplete: "current-password" },
  { name: "newPassword", label: "رمز عبور جدید", autocomplete: "new-password" },
  { name: "confirmation", label: "تکرار رمز عبور جدید", autocomplete: "new-password" },
] as const;

export function ManagerPasswordSettings() {
  const id = useId();
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [visible, setVisible] = useState<Partial<Record<typeof fields[number]["name"], boolean>>>({});

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    submitting.current = true;
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/auth/manager-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(fields.map(({ name }) => [name, values.get(name)]))),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        setError(result.error || "تغییر رمز عبور انجام نشد.");
        return;
      }
      form.reset();
      setVisible({});
      window.location.replace("/employee-login?passwordChanged=1");
    } catch {
      setError("ارتباط با سرور برقرار نشد.");
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return (
    <form dir="rtl" onSubmit={submit} className="max-w-md space-y-4">
      <h2 className="text-lg font-bold">تغییر رمز عبور</h2>
      <p className="text-sm">رمز جدید باید دست‌کم ۱۲ نویسه داشته باشد. پس از ذخیره، برای ورود دوباره از رمز جدید استفاده کنید.</p>
      {fields.map(({ name, label, autocomplete }) => (
        <div className="space-y-1" key={name}>
          <label className="block text-sm font-bold" htmlFor={id + name}>{label}</label>
          <div className="flex items-center gap-2">
            <input id={id + name} name={name} type={visible[name] ? "text" : "password"}
              autoComplete={autocomplete} maxLength={1024} required disabled={pending}
              spellCheck={false} autoCapitalize="off" dir="auto" className="atelier-input min-w-0 flex-1" />
            <button type="button" className="atelier-button-secondary"
              aria-label={`نمایش ${label}`} aria-pressed={Boolean(visible[name])}
              onClick={() => setVisible(values => ({ ...values, [name]: !values[name] }))}>
              {visible[name] ? "پنهان" : "نمایش"}
            </button>
          </div>
        </div>
      ))}
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      <button type="submit" className="atelier-button" disabled={pending}>
        {pending ? "در حال ذخیره…" : "ذخیره رمز عبور جدید"}
      </button>
    </form>
  );
}
