"use client";
import { useUrlState } from "@/lib/useUrlState";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Edit3, Eye, Search, UsersRound } from "lucide-react";
import { financialCustomerField, customerOptionLabels, isCustomCustomerField } from "@/lib/contractCustomerFields";
import { toLatinDigits, parseJalaliString, toJalaliDate } from "@/lib/dateUtils";
import { CustomerPhoneExport } from "./CustomerPhoneExport";
import { AtelierModal } from "./AtelierModal";
import { EmptyState, ErrorState, LoadingState } from "./StatusView";
import { atelierToast } from "@/lib/atelierFeedback";
import { CustomerProfileView } from "./CustomerProfileView";
import { JalaliDatePicker } from "@/components/ui/JalaliDatePicker";
import type { CustomerProfileData } from "@/lib/customerProfile";

const money = (value: unknown) =>
  value === null || value === undefined ? "—" : `${Number(value || 0).toLocaleString("fa-IR")} تومان`;
type CustomerEditTarget = { id: string; name: string; mobile: string; profile?: CustomerProfileData["customer"] };

type Sort = "newest" | "oldest" | "contracts" | "total" | "remaining" | "next";

export function ContractCustomersView({ customerId = null, onViewCustomer, onNavigate }: {
  customerId?: string | null;
  onViewCustomer: (id: string | null) => void;
  onNavigate: (section: string, id: string | null) => void;
}) {
  const [allowPhones, setAllowPhones] = useState(false);
  const [revision, setRevision] = useState(0);
  const [customers, setCustomers] = useState<any[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [query, setQuery] = useUrlState("query", ""),
    [sort, setSort] = useState<Sort>("newest"),
    [editing, setEditing] = useState<CustomerEditTarget | null>(null);
  const load = useCallback(() => {
    setLoading(true);
    fetch("/api/atelier/customers")
      .then((r) => r.json())
      .then((data) => {
        if (!data.success)
          throw new Error(data.error || "دریافت مشتریان ممکن نشد.");
        setAllowPhones(data.canExportPhones === true);
        setCustomers(data.customers || []);
        setError("");
      })
      .catch((reason) => setError(reason.message))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { if (!customerId) load(); }, [customerId, load]);
  const term = toLatinDigits(query.trim());
  const digits = term.replace(/[()\s-]/g, "");
  const rows = useMemo(
    () =>
      customers
        .filter(row => toLatinDigits(`${row.name} ${row.mobile}`).includes(term) ||
          (/^\+?\d+$/.test(digits) && [row.mobile, row.phone].some(value =>
            toLatinDigits(value ?? "").replace(/[()\s-]/g, "").includes(digits))))
        .sort((a, b) =>
          sort === "newest"
            ? +new Date(b.lastContract) - +new Date(a.lastContract)
            : sort === "oldest"
              ? +new Date(a.lastContract) - +new Date(b.lastContract)
              : sort === "contracts"
                ? b.contractCount - a.contractCount
                : sort === "total"
                  ? b.total - a.total
                  : sort === "remaining"
                    ? b.remaining - a.remaining
                    : +(a.nextProgram
                        ? new Date(a.nextProgram)
                        : new Date(8640000000000000)) -
                      +(b.nextProgram
                        ? new Date(b.nextProgram)
                        : new Date(8640000000000000)),
        ),
    [customers, term, digits, sort],
  );
  if (customerId) return <>
    <CustomerProfileView id={customerId} revision={revision} onBack={() => onViewCustomer(null)} onNavigate={onNavigate} onEdit={profile => setEditing({ id: profile.studio.id, name: profile.name, mobile: profile.mobile, profile })} />
    {editing && <CustomerEdit customer={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); setRevision(value => value + 1); }} />}
  </>;
  return (
    <div className="space-y-5">
      <div>
        <p className="atelier-kicker">فقط مشتریان دارای قرارداد رسمی</p>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="mt-1 text-2xl font-black">مشتریان</h1>
          {allowPhones && <CustomerPhoneExport />}
        </div>
        <p className="mt-2 text-xs text-zinc-500">
          مشتری جدید فقط هنگام ثبت قرارداد ساخته یا به پرونده موجود متصل می‌شود.
        </p>
      </div>
      <div className="atelier-panel grid gap-3 p-3 sm:grid-cols-[1fr_auto]">
        <label className="relative">
          <Search className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-600" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="جستجوی نام یا شماره تماس"
            className="atelier-input w-full py-2.5 pr-9"
          />
        </label>
        <select
          value={sort}
          onChange={(event) => setSort(event.target.value as Sort)}
          className="atelier-input py-2.5"
        >
          <option value="newest">جدیدترین</option>
          <option value="oldest">قدیمی‌ترین</option>
          <option value="contracts">بیشترین قرارداد</option>
          <option value="total">بیشترین مبلغ</option>
          <option value="remaining">بیشترین مانده</option>
          <option value="next">نزدیک‌ترین برنامه</option>
        </select>
      </div>
      {loading ? (
        <LoadingState />
      ) : error ? (
        <ErrorState text={error} retry={load} />
      ) : !rows.length ? (
        <EmptyState text="مشتری دارای قرارداد یافت نشد." />
      ) : (
        <div className="space-y-2">
          {rows.map((customer) => (
            <article
              key={customer.id}
              className="atelier-panel grid gap-3 p-4 sm:grid-cols-[1.2fr_.7fr_.8fr_.8fr_auto] sm:items-center"
            >
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-red-950 bg-red-950/20">
                  <UsersRound className="h-4 w-4 text-red-400" />
                </span>
                <span>
                  <strong className="block text-sm">{customer.name}</strong>
                  <span className="text-xs text-zinc-500" dir="ltr">
                    {customer.mobile}{customer.phone && <span className="block" dir="ltr">{customer.phone}</span>}
                  </span>
                </span>
              </div>
              <Info
                label="تعداد قرارداد"
                value={customer.contractCount.toLocaleString("fa-IR")}
              />
              <Info
                label="آخرین قرارداد"
                value={
                  customer.lastContract
                    ? toJalaliDate(customer.lastContract)
                    : "—"
                }
              />
              <Info
                label="نزدیک‌ترین برنامه"
                value={
                  customer.nextProgram
                    ? toJalaliDate(customer.nextProgram)
                    : "—"
                }
              />
              <div className="flex items-center gap-3 sm:justify-end">
                <button type="button" className="atelier-button-secondary inline-flex items-center gap-1.5 text-xs" aria-label={`مشاهده مشتری ${customer.name}`} onClick={() => onViewCustomer(customer.id)}><Eye className="h-4 w-4" />مشاهده</button>
                <span className="text-[10px] text-zinc-500">
                  جمع {money(customer.total)}
                  <b className="mt-1 block text-red-400">
                    مانده {money(customer.remaining)}
                  </b>
                </span>
                {customer.canEdit && <button
                  aria-label={`ویرایش مشتری ${customer.name}`}
                  onClick={async () => {
                    try {
                      const data = await fetch(`/api/atelier/customers/${customer.id}`, { cache: "no-store" }).then(response => response.json());
                      if (!data.success || !data.profile.access.canEdit) throw new Error(data.error || "ویرایش پرونده مجاز نیست.");
                      const profile = data.profile.customer;
                      setEditing({ id: profile.studio.id, name: profile.name, mobile: profile.mobile, profile });
                    } catch (error) { atelierToast(error instanceof Error ? error.message : "بارگذاری پرونده ممکن نشد.", "error"); }
                  }}
                  className="atelier-icon-button"
                >
                  <Edit3 className="h-4 w-4" />
                </button>}
              </div>
            </article>
          ))}
        </div>
      )}
      {editing && (
        <CustomerEdit
          customer={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <span className="text-[10px] text-zinc-600">
      {label}
      <b className="mt-1 block text-xs text-zinc-300">{value}</b>
    </span>
  );
}
function CustomerEdit({
  customer,
  onClose,
  onSaved,
}: {
  customer: CustomerEditTarget;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(customer.name),
    [mobile, setMobile] = useState(customer.mobile),
    [saving, setSaving] = useState(false);
  const [changes, setChanges] = useState<Record<string, string | boolean | null>>({});
  const profile = customer.profile;
  const studio = profile?.studio;
  const setField = (name: string, value: string | boolean | null) => setChanges(current => ({ ...current, [name]: value }));
  return (
    <AtelierModal title="ویرایش اطلاعات مشتری" onClose={onClose}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          setSaving(true);
          try {
            const data = await fetch(`/api/atelier/customers/${customer.id}`, {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ profileChanges: changes, expectedRevision: profile && studio ? { customer: profile.updatedAt, studio: studio.updatedAt } : undefined, ...(name !== customer.name ? { name } : {}), ...(mobile !== customer.mobile ? { mobile } : {}) }),
            }).then((r) => r.json());
            if (!data.success)
              throw new Error(data.error || "ویرایش انجام نشد.");
            atelierToast("اطلاعات مشتری ذخیره شد.", "success");
            onSaved();
          } catch (reason) {
            atelierToast(reason instanceof Error ? reason.message : "ویرایش انجام نشد.", "error");
          } finally {
            setSaving(false);
          }
        }}
        className="space-y-4"
      >
        <label>
          <span className="atelier-label">نام مشتری *</span>
          <input
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="atelier-input w-full py-2.5"
          />
        </label>
        <label>
          <span className="atelier-label">شماره تماس اول *</span>
          <input
            required
            value={mobile}
            onChange={(event) => setMobile(event.target.value)}
            className="atelier-input w-full py-2.5"
            dir="ltr"
          />
        </label>
        {profile && studio && <>
          <p className="text-xs text-zinc-500">این اطلاعات برای پرونده مشتری و قراردادهای آینده استفاده می‌شود. جزئیات هر قرارداد را از همان قرارداد ویرایش کنید.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {profile.profileFields.filter(field => profile.canEditCredit || !financialCustomerField(field.key)).map(field => {
              const { key, label, type, required } = field;
              const raw = Object.hasOwn(changes, key) ? changes[key] : field.value;
              const text = String(raw ?? "");
              const title = label + (required ? " *" : "");
              const props = { className: "atelier-input w-full py-2.5", value: text, required };
              if (type === "date") return <JalaliDatePicker key={key} label={title} required={required}
                value={isCustomCustomerField(key) ? parseJalaliString(text) : text || null}
                onChange={(date, jalali) => setField(key, date ? (isCustomCustomerField(key) ? jalali : date.toISOString()) : null)} />;
              if (type === "boolean") return <label key={key} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={raw === true} onChange={e => setField(key,e.target.checked)} />{title}</label>;
              return <label key={key}><span className="atelier-label">{title}</span>
                {type === "select" ? <select {...props} onChange={e => setField(key,e.target.value || null)}>
                  {key !== "vipLevel" && <option value="">تعیین نشده</option>}
                  {field.options.map(option => <option key={option} value={option}>
                    {!isCustomCustomerField(key) && Object.hasOwn(customerOptionLabels, option) ? customerOptionLabels[option] : option}
                  </option>)}
                </select> : type === "textarea" ? <textarea {...props} rows={2} onChange={e => setField(key,e.target.value)} />
                : <input {...props} type={type} step={type === "number" ? "any" : undefined} onChange={e => setField(key,e.target.value)} />}
              </label>;
            })}
          </div>
        </>}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="atelier-button-secondary"
          >
            انصراف
          </button>
          <button disabled={saving} className="atelier-button">
            ذخیره
          </button>
        </div>
      </form>
    </AtelierModal>
  );
}
