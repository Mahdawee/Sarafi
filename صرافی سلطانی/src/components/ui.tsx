import React, { createContext, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle, CalendarDays, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Inbox, Info,
  Loader2, Search, X, XCircle,
} from "lucide-react";
import {
  calendarInputExample, calendarMonthNames, calendarToIso, formatCalendarDate, isoToCalendar, monthLength,
  monthStartWeekday, parseDateInput, todayCalendar, WEEK_DAYS_SAT,
} from "../lib/jalali";
import { t } from "../i18n/runtime";
import { faDigits, persianDigitsEnabled } from "../lib/format";
import { matchesSearch } from "../lib/search";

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
          <div key={i.id} className={`toast ${i.kind}`} role={i.kind === "error" ? "alert" : "status"}>
            <i className="toast-ico" aria-hidden="true">
              {i.kind === "error" ? <XCircle size={16} /> : i.kind === "info" ? <Info size={16} /> : <CheckCircle2 size={16} />}
            </i>
            <span className="toast-text">{t(i.text)}</span>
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
  // جابه‌جایی پنجره با کشیدن سرتیتر؛ هر بار که باز می‌شود به وسط برمی‌گردد.
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  useEffect(() => { if (open) setPos({ x: 0, y: 0 }); }, [open]);
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (d) setPos({ x: d.ox + e.clientX - d.sx, y: d.oy + e.clientY - d.sy });
    };
    const up = () => { dragRef.current = null; };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
  }, []);
  const startDrag = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, input, select, textarea, a")) return;
    dragRef.current = { sx: e.clientX, sy: e.clientY, ox: pos.x, oy: pos.y };
  };
  if (!open) return null;
  return createPortal(
    <div className={`overlay ${variant}`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${size} ${variant}`} role="dialog" aria-modal="true"
        style={pos.x || pos.y ? { transform: `translate(${pos.x}px, ${pos.y}px)` } : undefined}>
        <div className="modal-head modal-drag" onPointerDown={startDrag} title={t("برای جابه‌جایی، سرتیتر را بکشید")}
          style={{ cursor: "move", touchAction: "none", userSelect: "none" }}>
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

const MONEY_FORMATS = new Map<string, Intl.NumberFormat>();
function moneyFormat(min: number, max: number): Intl.NumberFormat {
  const key = `${min}:${max}`;
  let f = MONEY_FORMATS.get(key);
  if (!f) {
    f = new Intl.NumberFormat("en-US", { minimumFractionDigits: min, maximumFractionDigits: max });
    MONEY_FORMATS.set(key, f);
  }
  return f;
}

export function Money({ value, decimals = 0, className = "" }: { value: number | string; decimals?: number; className?: string }) {
  const n = Number(String(value ?? 0).replace(/,/g, "")) || 0;
  return <span className={`num ${className}`} dir="ltr">{moneyFormat(decimals, Math.max(decimals, 2)).format(n)}</span>;
}

export function DateText({ value, long = false, withTime = false }: { value?: string | null; long?: boolean; withTime?: boolean }) {
  if (!value) return <span style={{ color: "var(--muted-2)" }}>—</span>;
  const j = formatCalendarDate(value, { long, withTime });
  return <span title={String(value)}>{j}</span>;
}


/* ------------------------------------------------------------------ */
/* Date picker (Jalali / Gregorian / Hijri)                           */
/* ------------------------------------------------------------------ */
const numText = (n: number) => persianDigitsEnabled() ? faDigits(String(n)) : String(n);

export function DatePicker({
  value, onChange, className = "", style, title, disabled, placeholder = "انتخاب تاریخ",
}: {
  value?: string | null;
  onChange?: (e: { target: { value: string } }) => void;
  className?: string; style?: React.CSSProperties; title?: string; disabled?: boolean; placeholder?: string;
}) {
  const iso = String(value || "");
  const display = iso ? formatCalendarDate(iso) : "";
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(display);
  const [invalid, setInvalid] = useState(false);
  const [view, setView] = useState(() => {
    const c = isoToCalendar(iso) || todayCalendar();
    return { y: c.y, m: c.m };
  });
  const [box, setBox] = useState<{ top?: number; bottom?: number; left: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const lastIso = useRef(iso);
  const invalidTimer = useRef<number | undefined>(undefined);
  const example = calendarInputExample();

  useEffect(() => {
    if (lastIso.current !== iso) {
      lastIso.current = iso;
      setDraft(iso ? formatCalendarDate(iso) : "");
      setInvalid(false);
      return;
    }
    // تغییر تقویم/زبان هنگام بسته‌بودن فیلد باید قالب نمایش را هم عوض کند.
    if (document.activeElement !== inputRef.current) setDraft(display);
  }, [iso, display]);

  useEffect(() => () => {
    if (invalidTimer.current) window.clearTimeout(invalidTimer.current);
  }, []);

  const place = useCallback(() => {
    const r = inputRef.current?.getBoundingClientRect();
    if (!r) return;
    const width = 306;
    const below = window.innerHeight - r.bottom;
    const up = below < 370 && r.top > below;
    setBox({
      ...(up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }),
      left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)),
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    place();
    const fn = () => place();
    window.addEventListener("resize", fn);
    window.addEventListener("scroll", fn, true);
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const outside = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || inputRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener("keydown", esc);
    document.addEventListener("mousedown", outside);
    return () => {
      window.removeEventListener("resize", fn);
      window.removeEventListener("scroll", fn, true);
      document.removeEventListener("keydown", esc);
      document.removeEventListener("mousedown", outside);
    };
  }, [open, place]);

  function openPanel() {
    if (disabled) return;
    const c = isoToCalendar(iso) || todayCalendar();
    setView({ y: c.y, m: c.m });
    setOpen(true);
  }

  function flashInvalid() {
    setInvalid(true);
    setDraft(display);
    if (invalidTimer.current) window.clearTimeout(invalidTimer.current);
    invalidTimer.current = window.setTimeout(() => setInvalid(false), 1800);
  }

  /** تایپ دستی با Enter/خروج از فیلد نهایی می‌شود؛ تاریخ کامل هم همان لحظه معتبر می‌گردد. */
  function commitTyped() {
    if (disabled) return;
    const text = draft.trim();
    if (!text) {
      if (iso) {
        lastIso.current = "";
        onChange?.({ target: { value: "" } });
      }
      setInvalid(false);
      return;
    }
    const next = parseDateInput(text);
    if (!next) { flashInvalid(); return; }
    lastIso.current = next;
    setDraft(formatCalendarDate(next));
    setInvalid(false);
    if (next !== iso) onChange?.({ target: { value: next } });
  }

  function shift(delta: number) {
    setView((v) => {
      let y = v.y, m = v.m + delta;
      while (m < 1) { m += 12; y -= 1; }
      while (m > 12) { m -= 12; y += 1; }
      return { y, m };
    });
  }

  function pick(day: number) {
    const next = calendarToIso({ y: view.y, m: view.m, d: day });
    lastIso.current = next;
    setDraft(formatCalendarDate(next));
    setInvalid(false);
    onChange?.({ target: { value: next } });
    setOpen(false);
  }

  function pickToday() {
    const t = todayCalendar();
    const next = calendarToIso(t);
    lastIso.current = next;
    setDraft(formatCalendarDate(next));
    setInvalid(false);
    onChange?.({ target: { value: next } });
    setOpen(false);
  }

  function clearDate() {
    lastIso.current = "";
    setDraft("");
    setInvalid(false);
    setOpen(false);
    onChange?.({ target: { value: "" } });
    inputRef.current?.focus();
  }

  const months = calendarMonthNames();
  const selected = isoToCalendar(iso);
  const today = todayCalendar();
  const days = monthLength(view.y, view.m);
  const lead = monthStartWeekday(view.y, view.m);
  const cells: Array<number | null> = Array.from({ length: lead }, () => null);
  for (let d = 1; d <= days; d++) cells.push(d);
  while (cells.length % 7) cells.push(null);

  return (
    <div className="date-wrap" style={style}>
      <input
        ref={inputRef} disabled={disabled} value={draft}
        placeholder={placeholder === "انتخاب تاریخ" ? example : t(placeholder)}
        title={invalid ? t("تاریخ نامعتبر است") : title || (iso ? String(iso) : `${t("انتخاب تاریخ")} — ${example}`)}
        className={`input date-input ${invalid ? "is-invalid" : ""} ${className}`}
        aria-invalid={invalid || undefined}
        autoComplete="off" inputMode="numeric" spellCheck={false}
        onFocus={() => setInvalid(false)}
        onChange={(e) => {
          const raw = e.target.value;
          setDraft(raw);
          setInvalid(false);
          setOpen(false);
          // اگر ترکیب فعلی یک تاریخ کامل و معتبر باشد، همان لحظه مقدار را به
          // فرم می‌دهیم تا ذخیره/فیلتر حتی پیش از blur از تاریخ درست استفاده کند.
          const next = parseDateInput(raw);
          if (next) {
            lastIso.current = next;
            if (next !== iso) onChange?.({ target: { value: next } });
          }
        }}
        onBlur={commitTyped}
        onMouseDown={(e) => { if (e.button === 0 && !open) openPanel(); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); commitTyped(); setOpen(false); }
          else if (e.key === "Escape") { e.preventDefault(); setDraft(display); setInvalid(false); setOpen(false); }
          else if (e.key === "ArrowDown") { e.preventDefault(); openPanel(); }
        }}
        aria-haspopup="dialog" aria-expanded={open}
      />
      <button type="button" className="date-chev" tabIndex={-1} aria-label={t("انتخاب تاریخ")}
        title={t("انتخاب تاریخ")} onMouseDown={(e) => e.preventDefault()} onClick={openPanel}>
        <CalendarDays size={14} />
      </button>
      {open && box && createPortal(
        <div ref={panelRef} className="date-panel" style={box} role="dialog" aria-label={t("انتخاب تاریخ")}>
          <div className="date-head">
            <button type="button" className="date-nav" onClick={() => shift(-1)} aria-label={t("ماه قبل")}><ChevronRight size={15} /></button>
            <div className="date-title"><b>{t(months[view.m - 1])}</b>
              <select className="date-year" value={view.y} aria-label={t("سال")}
                onChange={(e) => setView((v) => ({ ...v, y: Number(e.target.value) }))}>
                {Array.from({ length: 41 }, (_, i) => view.y - 20 + i).map((y) => (
                  <option key={y} value={y}>{numText(y)}</option>
                ))}
              </select>
            </div>
            <button type="button" className="date-nav" onClick={() => shift(1)} aria-label={t("ماه بعد")}><ChevronLeft size={15} /></button>
          </div>
          <div className="date-week">{WEEK_DAYS_SAT.map((d) => <span key={d}>{t(d)}</span>)}</div>
          <div className="date-grid">
            {cells.map((day, i) => {
              if (!day) return <span key={`e${i}`} className="date-cell date-blank" />;
              const isSel = selected && selected.y === view.y && selected.m === view.m && selected.d === day;
              const isToday = today.y === view.y && today.m === view.m && today.d === day;
              return (
                <button type="button" key={day} onClick={() => pick(day)}
                  className={`date-cell ${isSel ? "active" : ""} ${isToday ? "today" : ""}`}>{numText(day)}</button>
              );
            })}
          </div>
          <div className="date-foot">
            <button type="button" className="date-action" onClick={pickToday}>{t("امروز")}</button>
            <button type="button" className="date-action muted" onClick={clearDate}>{t("پاک کردن")}</button>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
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

export function Pagination({ page, pages, total, onPage, label = "ردیف", pageSize, onPageSize, pageSizes = [10, 20, 50, 100, 200] }: {
  page: number; pages: number; total: number; onPage: (p: number) => void; label?: string;
  pageSize?: number; onPageSize?: (n: number) => void; pageSizes?: number[];
}) {
  const last = Math.max(1, pages);
  const current = Math.min(last, Math.max(1, page));
  const [jump, setJump] = useState("");
  const list: number[] = [];
  let start = Math.max(1, current - 2);
  let end = Math.min(last, start + 4);
  start = Math.max(1, end - 4);
  for (let i = start; i <= end; i++) list.push(i);
  const go = (p: number) => onPage(Math.min(last, Math.max(1, p)));
  function submitJump() {
    const n = Number(jump.replace(/[^0-9]/g, ""));
    if (n) go(n);
    setJump("");
  }
  return (
    <div className="pagination">
      <span className="pager-info">
        {total.toLocaleString("fa-AF")} {label} · صفحه {current.toLocaleString("fa-AF")} از {last.toLocaleString("fa-AF")}
      </span>
      <div className="grow" />
      <button type="button" title="صفحهٔ اول" aria-label="صفحهٔ اول" onClick={() => go(1)} disabled={current <= 1}><ChevronsRight size={14} /></button>
      <button type="button" className="page-step" title="پنج صفحه قبل" aria-label="پنج صفحه قبل" onClick={() => go(current - 5)} disabled={current <= 1}>−۵</button>
      <button type="button" title="صفحهٔ قبل" aria-label="صفحهٔ قبل" onClick={() => go(current - 1)} disabled={current <= 1}><ChevronRight size={14} /></button>
      {list.map((p) => (
        <button key={p} type="button" className={p === current ? "active" : ""} onClick={() => go(p)}>{p.toLocaleString("fa-AF")}</button>
      ))}
      <button type="button" title="صفحهٔ بعد" aria-label="صفحهٔ بعد" onClick={() => go(current + 1)} disabled={current >= last}><ChevronLeft size={14} /></button>
      <button type="button" className="page-step" title="پنج صفحه بعد" aria-label="پنج صفحه بعد" onClick={() => go(current + 5)} disabled={current >= last}>+۵</button>
      <button type="button" title="صفحهٔ آخر" aria-label="صفحهٔ آخر" onClick={() => go(last)} disabled={current >= last}><ChevronsLeft size={14} /></button>
      {last > 7 && (
        <label className="page-jump">
          برو به
          <input value={jump} inputMode="numeric" onChange={(e) => setJump(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submitJump(); } }}
            onBlur={submitJump} aria-label="شماره صفحه" />
        </label>
      )}
      {pageSize != null && onPageSize && (
        <label className="page-size" title="تعداد سطرهای این جدول در هر صفحه">
          <span>در صفحه</span>
          <select value={pageSize} onChange={(e) => onPageSize(Number(e.target.value))} aria-label="تعداد سطر در صفحه">
            {pageSizes.map((n) => <option key={n} value={n}>{n.toLocaleString("fa-AF")}</option>)}
          </select>
        </label>
      )}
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

/**
 * بخش جمع‌شوندهٔ فرم — در فرم ثبت مشتری بخش‌های KYC و غیرضروری پیش‌فرض
 * بسته‌اند و کاربر در صورت نیاز با یک کلیک بازشان می‌کند.
 */
export function FormSection({ title, defaultOpen = false, children }: {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`fsec ${open ? "open" : ""}`}>
      <button type="button" className="fsec-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span>{title}</span>
        <ChevronDown className="chev" size={15} />
      </button>
      {open && <div className="fsec-body">{children}</div>}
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

export function SearchSelect({
  value, onChange, options, placeholder = "انتخاب…", allowEmpty = false, emptyLabel = "همه",
  className = "", style, disabled,
}: {
  value: string; onChange: (v: string) => void; options: Option[]; placeholder?: string;
  allowEmpty?: boolean; emptyLabel?: string; className?: string; style?: React.CSSProperties; disabled?: boolean;
}) {
  const all = useMemo(
    () => (allowEmpty ? [{ value: "", label: t(emptyLabel) }, ...options] : options),
    [allowEmpty, emptyLabel, options]
  );
  const selected = all.find((o) => o.value === value);
  const [q, setQ] = useState(selected?.label || "");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [box, setBox] = useState<{ top?: number; bottom?: number; left: number; width: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => { if (!open) setQ(selected?.label || ""); }, [selected?.label, open]);

  const place = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = Math.max(r.width, 220);
    const below = window.innerHeight - r.bottom;
    const up = below < 230 && r.top > below;
    setBox({
      ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
      left: Math.max(6, Math.min(r.left, window.innerWidth - width - 6)),
      width,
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

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    // وقتی متن جستجو همان برچسب انتخاب فعلی است، یعنی کاربر فقط فوکوس کرده؛
    // همهٔ گزینه‌ها نمایش داده می‌شوند تا برای تغییر انتخاب لازم نباشد اول متن را پاک کند.
    if (!needle || (selected && q.trim() === selected.label.trim())) return all;
    return all.filter((o) => matchesSearch([o.label, o.sub], q));
  }, [all, q, selected]);

  useEffect(() => { setActive((i) => Math.max(0, Math.min(i, filtered.length - 1))); }, [filtered.length]);
  useEffect(() => {
    const el = panelRef.current?.querySelector<HTMLElement>(".select-row.active");
    el?.scrollIntoView?.({ block: "nearest" });
  }, [active, open]);

  function choose(opt?: Option) {
    if (!opt) return;
    onChange(opt.value);
    setQ(opt.label);
    setOpen(false);
    inputRef.current?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      setActive((i) => Math.min(filtered.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      if (open) { e.preventDefault(); choose(filtered[active]); }
    } else if (e.key === "Escape") {
      setOpen(false); setQ(selected?.label || "");
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  }

  return (
    <div className={`select-wrap${open ? " is-open" : ""}${disabled ? " is-disabled" : ""} ${className}`} style={style}>
      <input
        ref={inputRef} className="input select2-input" value={q} disabled={disabled}
        placeholder={placeholder} role="combobox" aria-expanded={open} aria-autocomplete="list"
        aria-haspopup="listbox" aria-disabled={disabled || undefined}
        onFocus={(e) => {
          setOpen(true);
          setActive(Math.max(0, all.findIndex((o) => o.value === value)));
          if (selected) e.currentTarget.select();
        }}
        onClick={(e) => {
          if (disabled) return;
          setOpen(true);
          if (!open) e.currentTarget.select();
        }}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onKeyDown={onKeyDown}
        onBlur={() => setTimeout(() => { setOpen(false); setQ(selected?.label || ""); }, 150)}
      />
      <ChevronDown className="select-chev" size={13} />
      {open && box && createPortal(
        <div ref={panelRef} className="drop-panel" style={{ ...box }} onMouseDown={(e) => e.preventDefault()}>
          {filtered.map((o, i) => (
            <div key={`${o.value}-${i}`} className={`select-row ${i === active ? "active" : ""}`}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => { e.preventDefault(); choose(o); }}
              onClick={() => choose(o)}>
              <span>{t(o.label)}</span>
              {o.sub && <small>{o.sub}</small>}
              {o.value === value && <Check className="check" size={12} />}
            </div>
          ))}
          {!filtered.length && <div className="drop-empty">موردی پیدا نشد</div>}
        </div>,
        document.body
      )}
    </div>
  );
}

export function CurrencySelect({ value, onChange, currencies, includeAll, placeholder = "انتخاب ارز" }: {
  value: string; onChange: (v: string) => void; currencies: any[]; includeAll?: boolean; placeholder?: string;
}) {
  return (
    <SearchSelect
      value={value} onChange={onChange} placeholder={placeholder}
      options={currencies.map((c) => ({ value: c.uid, label: c.name, sub: c.symbol }))}
      allowEmpty={!!includeAll} emptyLabel="همه ارزها"
    />
  );
}

// چند انتخاب‌گر مشتری در یک فورم معمولاً همان آرایهٔ customers را می‌گیرند؛
// مرتب‌سازی دوبارهٔ هزاران رکورد برای هر انتخاب‌گر لازم نیست.
const sortedCustomerCache = new WeakMap<any[], any[]>();

function orderedCustomers(customers: any[]): any[] {
  if (!customers.length) return customers;
  const cached = sortedCustomerCache.get(customers);
  if (cached) return cached;
  const sorted = [...customers].sort((a, b) => {
    const na = Number(String(a?.account ?? "").replace(/\D/g, ""));
    const nb = Number(String(b?.account ?? "").replace(/\D/g, ""));
    const va = Number.isFinite(na) && na > 0 ? na : Number.MAX_SAFE_INTEGER;
    const vb = Number.isFinite(nb) && nb > 0 ? nb : Number.MAX_SAFE_INTEGER;
    return va - vb || String(a?.account ?? "").localeCompare(String(b?.account ?? ""), "fa");
  });
  sortedCustomerCache.set(customers, sorted);
  return sorted;
}

export function CustomerPicker({
  value, onChange, placeholder = "جستجوی مشتری…", customers, allowEmpty = true, autoFocus, disabled,
}: {
  value: string; onChange: (uid: string, customer?: any) => void; placeholder?: string;
  customers: any[]; allowEmpty?: boolean; autoFocus?: boolean; disabled?: boolean;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [box, setBox] = useState<{ top?: number; bottom?: number; left: number; width: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const ordered = useMemo(() => orderedCustomers(customers), [customers]);
  const selected = useMemo(() => (value ? ordered.find((c) => c.uid === value) : undefined), [ordered, value]);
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

  // فیلتر هزاران مشتری را به یک فریم بعد موکول می‌کنیم تا تایپ روان بماند.
  const deferredQ = useDeferredValue(q);
  const needle = deferredQ.trim().toLowerCase();
  const selectedLabel = selected ? labelOf(selected) : "";
  const atSelectedLabel = !!selected && q.trim() === selectedLabel.trim();
  const filtered = useMemo(() => ordered.filter((c) => {
    if (!needle || atSelectedLabel) return true;
    return matchesSearch([
      c.name_full, c.firstname, c.lastname, c.account, c.phone,
      c.whatsapp, c.uid, c.type_label,
    ], deferredQ);
  }), [ordered, needle, atSelectedLabel, deferredQ]);

  // برای سرعت، ابتدا ۶۰ نتیجه نشان می‌دهیم؛ ولی با دکمهٔ «نمایش همه» کاربر
  // می‌تواند تمام مشتریان را ببیند. دیگر پیام «جستجو را دقیق‌تر کنید» بدون
  // جستجو نمایش داده نمی‌شود.
  const MAX_DROPDOWN = 60;
  const visible = showAll ? filtered : filtered.slice(0, MAX_DROPDOWN);
  const hiddenCount = filtered.length - visible.length;

  useEffect(() => { setActive(0); }, [needle, open, showAll]);
  useEffect(() => { setActive((i) => Math.min(i, Math.max(0, visible.length - 1))); }, [visible.length]);
  useEffect(() => { if (!open) setShowAll(false); }, [open]);
  useEffect(() => {
    const el = panelRef.current?.querySelector<HTMLElement>(".drop-row.active");
    el?.scrollIntoView?.({ block: "nearest" });
  }, [active, open]);

  function chooseCustomer(c: any) {
    if (!c) return;
    onChange(c.uid, c);
    setQ(labelOf(c));
    setOpen(false);
  }

  function pick(index: number) {
    chooseCustomer(visible[index]);
  }

  function openList() {
    if (disabled) return;
    setOpen(true);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      setActive((i) => Math.min(Math.max(0, visible.length - 1), i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      if (open) { e.preventDefault(); pick(active); }
    } else if (e.key === "Escape") {
      setOpen(false); setQ(selected ? labelOf(selected) : "");
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  }

  return (
    <div className={`select-wrap customer-picker${open ? " is-open" : ""}${disabled ? " is-disabled" : ""}`}>
      <input
        ref={inputRef}
        className="input select2-input" value={q} autoFocus={autoFocus} disabled={disabled}
        placeholder={placeholder} role="combobox" aria-expanded={open} aria-autocomplete="list"
        aria-haspopup="listbox" aria-disabled={disabled || undefined}
        onClick={(e) => { openList(); if (!open) e.currentTarget.select(); }}
        onChange={(e) => { setQ(e.target.value); setOpen(true); if (!e.target.value && allowEmpty) onChange(""); }}
        onFocus={(e) => { openList(); if (selected) e.currentTarget.select(); }}
        onKeyDown={onKeyDown}
        onBlur={() => setTimeout(() => { setOpen(false); setQ(selected ? labelOf(selected) : ""); }, 160)}
      />
      <ChevronDown className="select-chev" size={13} />
      {open && box && createPortal(
        <div ref={panelRef} className="drop-panel" style={{ ...box }} role="listbox"
          onMouseDown={(e) => e.preventDefault()}>
          {allowEmpty && <div className="cust-cell drop-row" onClick={() => { onChange(""); setQ(""); setOpen(false); }}>
            <span className="select2-acc">—</span>
            <b>{t("بدون حساب / نقد")}</b>
          </div>}
          {visible.map((c, i) => {
            const name = c.name_full || `${c.firstname ?? ""} ${c.lastname ?? ""}`.trim();
            return (
              <div key={c.uid} className={`cust-cell drop-row ${i === active ? "active" : ""}`}
                role="option" aria-selected={c.uid === value}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => { e.preventDefault(); chooseCustomer(c); }}
                onClick={() => chooseCustomer(c)}>
                <span className="select2-acc" dir="ltr">{c.account != null && c.account !== "" ? c.account : "—"}</span>
                <div style={{ minWidth: 0 }}>
                  <b>{name || "(بی‌نام)"}</b>
                  <span>
                    {c.type_label || c.type || "مشتری"}
                    {c.phone ? ` · ${c.phone}` : ""}
                    {c.is_temporary === "yes" ? ` · ${t("متفرقه")}` : ""}
                  </span>
                </div>
                {c.uid === value && <Check className="check" size={12} />}
              </div>
            );
          })}
          {!visible.length && <div className="drop-empty">{t("مشتری پیدا نشد")}</div>}
          {hiddenCount > 0 && (
            <button type="button" className="drop-more drop-more-btn" onClick={() => { setShowAll(true); setActive(0); }}>
              {t("نمایش همه")} ({filtered.length.toLocaleString("fa-AF")})
            </button>
          )}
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
  // نشانِ ساده و یکدست: حرف S روی کاغذ کرمی؛ بدون گرادیانت و بدون نقطهٔ رنگی
  // (نقطهٔ رنگی شبیه نشانگر وضعیت آنلاین دیده می‌شد).
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <rect width="64" height="64" rx="17" fill="#FCFBF8" />
      <rect x="0.75" y="0.75" width="62.5" height="62.5" rx="16.25" stroke="#E7E3DA" strokeWidth="1.5" />
      <path d="M40.5 23.2c0-4.1-3.7-6.9-8.2-6.9-4.6 0-8.2 2.8-8.2 6.9 0 4.2 3.7 5.9 8.2 7 4.6 1.1 8.2 2.9 8.2 7.1 0 4.2-3.7 7-8.2 7-4.6 0-8.2-2.8-8.2-7" stroke="#1B1F2A" strokeWidth="3.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
