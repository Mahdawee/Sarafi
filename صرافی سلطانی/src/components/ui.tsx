import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle, Check, CheckCircle2, ChevronLeft, ChevronRight, Inbox, Info,
  Loader2, Search, X, XCircle,
} from "lucide-react";
import { toJalali } from "../lib/jalali";
import { t } from "../i18n/runtime";

/* ------------------------------------------------------------------ */
/* Toast                                                               */
/* ------------------------------------------------------------------ */
type ToastKind = "success" | "error" | "info";
interface ToastItem { id: number; kind: ToastKind; text: string }
const ToastCtx = createContext<{ push: (text: string, kind?: ToastKind) => void }>({ push: () => {} });

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((text: string, kind: ToastKind = "success") => {
    const id = Date.now() + Math.random();
    setItems((prev) => [...prev, { id, kind, text }]);
    setTimeout(() => setItems((prev) => prev.filter((i) => i.id !== id)), 4200);
  }, []);
  return (
    <ToastCtx.Provider value={{ push }}>
      {children}
      <div className="toasts">
        {items.map((i) => (
          <div key={i.id} className={`toast ${i.kind === "error" ? "error" : ""}`}>
            {i.kind === "error" ? <XCircle /> : i.kind === "info" ? <Info /> : <CheckCircle2 />}
            <span>{t(i.text)}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export function useToast() { return useContext(ToastCtx); }

/* ------------------------------------------------------------------ */
/* Modal                                                               */
/* ------------------------------------------------------------------ */
export function Modal({
  open, onClose, title, sub, children, footer, size = "", variant = "",
}: {
  open: boolean; onClose: () => void; title: string; sub?: string;
  children: React.ReactNode; footer?: React.ReactNode; size?: "" | "lg" | "xl";
  variant?: "" | "balance";
}) {
  useEffect(() => {
    if (!open) return;
    const fn = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", fn);
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", fn); document.body.style.overflow = ""; };
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className={`overlay ${variant}`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${size} ${variant}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          <div>
            <h3>{title}</h3>
            {sub && <div className="sub">{sub}</div>}
          </div>
          <button className="icon-btn close" onClick={onClose} aria-label="بستن"><X /></button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}

export function Confirm({
  open, onClose, onConfirm, title = "تأیید حذف", text, danger = true, confirmText = "حذف کن",
}: {
  open: boolean; onClose: () => void; onConfirm: () => void | Promise<void>;
  title?: string; text?: React.ReactNode; danger?: boolean; confirmText?: string;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open={open} onClose={onClose} title={title}
      footer={
        <>
          <button className={`btn ${danger ? "btn-danger" : "btn-primary"}`} disabled={busy}
            onClick={async () => { setBusy(true); try { await onConfirm(); onClose(); } finally { setBusy(false); } }}>
            {busy ? <Loader2 className="spin" /> : <Check />} {confirmText}
          </button>
          <button className="btn btn-ghost" onClick={onClose}>انصراف</button>
        </>
      }
    >
      <div style={{ fontSize: 13, lineHeight: 2 }}>{text}</div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Basic                                                               */
/* ------------------------------------------------------------------ */
export function PageHead({ title, desc, actions }: { title: string; desc?: string; actions?: React.ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1 className="title">{title}</h1>
        {desc && <div className="desc">{desc}</div>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}

export function Field({ label, req, hint, children, style }: {
  label?: React.ReactNode; req?: boolean; hint?: string; children: React.ReactNode; style?: React.CSSProperties;
}) {
  return (
    <div className="field" style={style}>
      {label && <label>{label}{req && <span className="req">*</span>}</label>}
      {children}
      {hint && <div className="field-hint">{hint}</div>}
    </div>
  );
}

export function Money({ value, decimals = 0, className = "" }: { value: number | string; decimals?: number; className?: string }) {
  const n = Number(String(value ?? 0).replace(/,/g, "")) || 0;
  return <span className={`num ${className}`} dir="ltr">{n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: Math.max(decimals, 2) })}</span>;
}

export function DateText({ value, long = false, withTime = false }: { value?: string | null; long?: boolean; withTime?: boolean }) {
  if (!value) return <span style={{ color: "var(--muted-2)" }}>—</span>;
  const j = toJalali(value, withTime || !long);
  return <span title={String(value)}>{j}</span>;
}

export function UserCell({ name, sub }: { name: string; sub?: string }) {
  return (
    <div className="cust-cell">
      <div style={{ minWidth: 0 }}>
        <b>{name || "—"}</b>
        {sub && <span>{sub}</span>}
      </div>
    </div>
  );
}

export function Empty({ title = "موردی یافت نشد", desc, action }: { title?: string; desc?: string; action?: React.ReactNode }) {
  return (
    <div className="empty">
      <Inbox />
      <b>{title}</b>
      {desc && <span>{desc}</span>}
      {action && <div style={{ marginTop: 14 }}>{action}</div>}
    </div>
  );
}

export function Loading({ text = "در حال بارگیری…" }: { text?: string }) {
  return (
    <div className="empty">
      <div className="spinner" style={{ width: 26, height: 26, marginBottom: 12 }} />
      <b>{text}</b>
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div className="notice danger" style={{ margin: 16 }}>
      <AlertTriangle />
      <div>
        <b>خطا در بارگیری داده‌ها</b>
        <div style={{ opacity: .85, marginTop: 2 }}>{t(error)}</div>
        {onRetry && <button className="btn btn-sm" style={{ marginTop: 8 }} onClick={onRetry}>تلاش دوباره</button>}
      </div>
    </div>
  );
}

export function Pagination({ page, pages, total, onPage, label = "ردیف" }: {
  page: number; pages: number; total: number; onPage: (p: number) => void; label?: string;
}) {
  const list: number[] = [];
  const start = Math.max(1, page - 2);
  const end = Math.min(pages, start + 4);
  for (let i = start; i <= end; i++) list.push(i);
  return (
    <div className="pagination">
      <span>{total.toLocaleString("fa-AF")} {label}</span>
      <div className="grow" />
      <button onClick={() => onPage(page - 1)} disabled={page <= 1}><ChevronRight size={14} /></button>
      {list.map((p) => (
        <button key={p} className={p === page ? "active" : ""} onClick={() => onPage(p)}>{p.toLocaleString("fa-AF")}</button>
      ))}
      <button onClick={() => onPage(page + 1)} disabled={page >= pages}><ChevronLeft size={14} /></button>
    </div>
  );
}

export function SearchInput({ value, onChange, placeholder = "جستجو…", style }: {
  value: string; onChange: (v: string) => void; placeholder?: string; style?: React.CSSProperties;
}) {
  return (
    <div className="search-field" style={style}>
      <Search />
      <input className="input" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </div>
  );
}

export function Notice({ kind = "info", title, children }: { kind?: "info" | "warn" | "danger" | "ok"; title?: string; children: React.ReactNode }) {
  const Icon = kind === "warn" || kind === "danger" ? AlertTriangle : kind === "ok" ? CheckCircle2 : Info;
  return (
    <div className={`notice ${kind}`}>
      <Icon />
      <div>{title && <b style={{ display: "block", marginBottom: 2 }}>{title}</b>}{children}</div>
    </div>
  );
}

export function Tabs({ tabs, value, onChange }: {
  tabs: { id: string; label: string; count?: number }[]; value: string; onChange: (id: string) => void;
}) {
  return (
    <div className="tabs">
      {tabs.map((t) => (
        <button key={t.id} className={t.id === value ? "active" : ""} onClick={() => onChange(t.id)}>
          {t.label}{t.count != null && <span style={{ marginRight: 5, opacity: .6, fontSize: 10 }}>({t.count.toLocaleString("fa-AF")})</span>}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Selects                                                             */
/* ------------------------------------------------------------------ */
export interface Option { value: string; label: string; sub?: string }

export function CurrencySelect({ value, onChange, currencies, includeAll, placeholder = "انتخاب ارز" }: {
  value: string; onChange: (v: string) => void; currencies: any[]; includeAll?: boolean; placeholder?: string;
}) {
  return (
    <select className="select" value={value} onChange={(e) => onChange(e.target.value)}>
      {!value && <option value="">{placeholder}</option>}
      {includeAll && <option value="">همه ارزها</option>}
      {currencies.map((c) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
    </select>
  );
}

export function CustomerPicker({
  value, onChange, placeholder = "جستجوی مشتری…", customers, allowEmpty = true, autoFocus,
}: {
  value: string; onChange: (uid: string, customer?: any) => void; placeholder?: string;
  customers: any[]; allowEmpty?: boolean; autoFocus?: boolean;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [box, setBox] = useState<{ top?: number; bottom?: number; left: number; width: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const selected = customers.find((c) => c.uid === value);
  const labelOf = (c: any) => {
    const name = c?.name_full || `${c?.firstname ?? ""} ${c?.lastname ?? ""}`.trim();
    return `${c?.account != null && c?.account !== "" ? `${c.account} — ` : ""}${name || "(بی‌نام)"}`;
  };
  useEffect(() => {
    if (selected) setQ(labelOf(selected));
    else if (!value) setQ("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, selected]);

  // فهرست در body و با position:fixed رندر می‌شود تا داخل مودال/جدول
  // بریده نشود و همیشه بالاتر از پنل‌های دیگر دیده شود.
  const place = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    const up = below < 220 && r.top > below;
    setBox({
      ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
      left: Math.max(6, Math.min(r.left, window.innerWidth - Math.max(r.width, 250) - 6)),
      width: Math.max(r.width, 250),
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    place();
    const fn = () => place();
    window.addEventListener("resize", fn);
    window.addEventListener("scroll", fn, true);
    return () => { window.removeEventListener("resize", fn); window.removeEventListener("scroll", fn, true); };
  }, [open, place]);

  const needle = q.trim().toLowerCase();
  const filtered = customers.filter((c) => {
    if (!needle) return true;
    const label = (c.name_full || `${c.firstname ?? ""} ${c.lastname ?? ""}`).toLowerCase();
    return label.includes(needle) || String(c.account ?? "").toLowerCase().includes(needle);
  }).slice(0, 50);

  return (
    <div>
      <input
        ref={inputRef}
        className="input select2-input" value={q} autoFocus={autoFocus}
        placeholder={placeholder}
        aria-expanded={open}
        onChange={(e) => { setQ(e.target.value); setOpen(true); if (!e.target.value && allowEmpty) onChange(""); }}
        onFocus={() => { setOpen(true); if (selected) setQ(""); }}
        onBlur={() => setTimeout(() => { setOpen(false); setQ(selected ? labelOf(selected) : ""); }, 160)}
      />
      {open && box && createPortal(
        <div className="drop-panel" style={{ ...box }} onMouseDown={(e) => e.preventDefault()}>
          {allowEmpty && <div className="cust-cell drop-row" onMouseDown={() => { onChange(""); setOpen(false); }}>
            <span className="select2-acc">—</span>
            <b>بدون حساب / نقد</b>
          </div>}
          {filtered.map((c) => {
            const name = c.name_full || `${c.firstname ?? ""} ${c.lastname ?? ""}`.trim();
            return (
              <div key={c.uid} className="cust-cell drop-row"
                onMouseDown={() => { onChange(c.uid, c); setOpen(false); }}>
                <span className="select2-acc" dir="ltr">{c.account != null && c.account !== "" ? c.account : "—"}</span>
                <div style={{ minWidth: 0 }}>
                  <b>{name || "(بی‌نام)"}</b>
                  <span>{c.type_label || c.type || "مشتری"}</span>
                </div>
              </div>
            );
          })}
          {!filtered.length && <div className="drop-empty">مشتری پیدا نشد</div>}
        </div>,
        document.body
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Brand                                                               */
/* ------------------------------------------------------------------ */
export function Logo({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="soltani-logo-ink" x1="18" y1="14" x2="48" y2="52" gradientUnits="userSpaceOnUse">
          <stop stopColor="#2A2F3A" />
          <stop offset="1" stopColor="#111318" />
        </linearGradient>
        <linearGradient id="soltani-logo-accent" x1="38" y1="14" x2="54" y2="34" gradientUnits="userSpaceOnUse">
          <stop stopColor="#818CF8" />
          <stop offset="1" stopColor="#4F46E5" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="17" fill="#FCFBF8" />
      <rect x="0.75" y="0.75" width="62.5" height="62.5" rx="16.25" stroke="#E7E3DA" strokeWidth="1.5" />
      <path d="M40.5 23.2c0-4.1-3.7-6.9-8.2-6.9-4.6 0-8.2 2.8-8.2 6.9 0 4.2 3.7 5.9 8.2 7 4.6 1.1 8.2 2.9 8.2 7.1 0 4.2-3.7 7-8.2 7-4.6 0-8.2-2.8-8.2-7" stroke="url(#soltani-logo-ink)" strokeWidth="3.8" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="45.5" cy="20.5" r="4.2" fill="url(#soltani-logo-accent)" />
    </svg>
  );
}
