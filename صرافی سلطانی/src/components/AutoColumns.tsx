import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Columns3, RotateCcw } from "lucide-react";
import { MAX_COL_WIDTH, MIN_COL_WIDTH, WidthInput } from "./WidthInput";
import { applyTableColumns } from "./DataTools";

type AutoSettings = { hidden: number[]; widths: Record<string, number> };
type TableEntry = { table: HTMLTableElement; key: string; labels: string[]; host: HTMLElement; button: HTMLButtonElement; settings: AutoSettings };

const KEY = "soltani.autoColumns.v1";

function store(): Record<string, AutoSettings> {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || "{}");
    return value && typeof value === "object" ? value : {};
  } catch { return {}; }
}

function read(key: string): AutoSettings {
  const all = store();
  const value = all[key];
  return {
    hidden: Array.isArray(value?.hidden) ? value.hidden.filter((n: any) => Number.isInteger(n)) : [],
    widths: value?.widths && typeof value.widths === "object" ? value.widths : {},
  };
}

function write(key: string, value: AutoSettings) {
  try {
    const all = store();
    all[key] = value;
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch { /* ignore */ }
}


function apply(table: HTMLTableElement, settings: AutoSettings) {
  // جدول‌های AutoColumns هم مثل بقیه باید colgroup را کنار بگذارند، fixed
  // شوند و colspanهای footer را با ستون‌های پنهان هماهنگ کنند.
  applyTableColumns(table, settings.hidden, settings.widths, { adjustSpans: true, markManaged: false });
}

function headerLabels(table: HTMLTableElement): string[] {
  const row = table.tHead?.rows[table.tHead.rows.length - 1];
  if (!row) return [];
  const labels: string[] = [];
  Array.from(row.cells).forEach((cell, i) => {
    const text = (cell.textContent || "").trim() || `ستون ${i + 1}`;
    // سرستون‌های گروهی colspan دارند؛ برای هر ستون پایه یک برچسب لازم است
    // وگرنه ایندکس‌ها جابه‌جا می‌شوند و پنهان‌کردن، ستون دیگری را می‌برد.
    const span = Math.max(1, cell.colSpan || 1);
    for (let k = 0; k < span; k += 1) labels.push(span > 1 ? `${text} ${k + 1}` : text);
  });
  return labels;
}

function tableKey(table: HTMLTableElement, labels: string[], tables: HTMLTableElement[]): string {
  const signature = labels.join("|");
  let base = `${location.pathname}|${signature}`;
  let n = 0;
  for (const t of tables) {
    if (t === table) break;
    const row = t.tHead?.rows[t.tHead.rows.length - 1];
    const l = row ? Array.from(row.cells).map((c) => (c.textContent || "").trim()).join("|") : "";
    if (l === signature) n += 1;
  }
  return n ? `${base}#${n}` : base;
}

/** دکمهٔ کوچک تنظیم ستون‌ها برای هر جدولی که خودش منوی ستون ندارد. */
export function AutoColumns() {
  const entriesRef = useRef<TableEntry[]>([]);
  const [active, setActive] = useState<TableEntry | null>(null);
  const [box, setBox] = useState<{ top: number; left: number } | null>(null);
  const [settings, setSettings] = useState<AutoSettings>({ hidden: [], widths: {} });
  const panelRef = useRef<HTMLDivElement>(null);

  const open = useCallback((entry: TableEntry) => {
    const r = entry.button.getBoundingClientRect();
    setBox({ top: Math.max(6, Math.min(window.innerHeight - 426, r.bottom + 6)), left: Math.max(6, Math.min(r.left, window.innerWidth - 326)) });
    setActive(entry);
    setSettings(entry.settings);
    apply(entry.table, entry.settings);
  }, []);

  const scan = useCallback(() => {
    const next: TableEntry[] = [];
    const seen = new Set<HTMLTableElement>();
    const previous = new Map(entriesRef.current.map((entry) => [entry.table, entry]));
    const tables = Array.from(document.querySelectorAll<HTMLTableElement>("table.tbl"));
    tables.forEach((table) => {
      // اگر همین جدول منوی اختصاصی دارد (در تولبار کارت، یا در نوار ابزار
      // جدول‌های ثبت چندگانه) منوی عمومی نباید دکمه/تنظیمات دوم بسازد.
      const manualMenu = table.closest(".entry-table-wrap")?.parentElement?.querySelector(".entry-table-tools .col-menu-btn")
        || table.closest(".card")?.querySelector(".col-menu-btn")
        || table.closest(".page")?.querySelector(".page-head .col-menu-btn");
      if (table.dataset.colManaged === "1" || manualMenu) {
        // منوی اختصاصی همان صفحه فعال است.
        const managed = entriesRef.current.find((e) => e.table === table);
        managed?.host.remove();
        delete table.dataset.autoCols;
        return;
      }
      const labels = headerLabels(table);
      if (!labels.length) return;
      const key = tableKey(table, labels, tables);
      const old = previous.get(table);
      if (old?.host.isConnected && old.table.isConnected) {
        const keyChanged = old.key !== key;
        if (keyChanged) { old.key = key; old.settings = read(key); }
        old.labels = labels;
        // بعد از هر رندر/صفحه‌بندی، کلاس‌های ستون‌های پنهان و عرض‌ها باید
        // دوباره اعمال شوند؛ فقط برای جدول‌هایی که تنظیمات دارند.
        if (keyChanged || old.settings.hidden.length || Object.keys(old.settings.widths).length) {
          apply(table, old.settings);
        }
        next.push(old); seen.add(table); return;
      }
      const card = table.closest(".card");
      const head = card?.querySelector(".card-head") as HTMLElement | null;
      const wrap = table.closest(".table-wrap") as HTMLElement | null;
      const entryWrap = table.closest(".entry-table-wrap") as HTMLElement | null;
      const host = document.createElement("span");
      host.className = "auto-col-host";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "auto-col-btn";
      button.title = "تنظیم ستون‌ها";
      button.setAttribute("aria-label", "تنظیم ستون‌ها");
      button.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2" fill="var(--card)"/><circle cx="16" cy="12" r="2" fill="var(--card)"/><circle cx="10" cy="18" r="2" fill="var(--card)"/></svg><span>تنظیم ستون‌ها</span>';
      const entry: TableEntry = { table, key, labels, host, button, settings: read(key) };
      button.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const value = read(entry.key);
        entry.settings = value;
        open(entry);
      });
      host.appendChild(button);
      if (head) {
        head.appendChild(host);
      } else if (entryWrap) {
        // جدول‌های ثبت چندگانهٔ داخل مودال‌ها کارت/هدر ندارند؛ دکمه را
        // به‌صورت یک نوار کوچک بالای خودِ جدول می‌گذاریم تا روی ستون‌ها نیفتد.
        host.classList.add("floating");
        entryWrap.parentNode?.insertBefore(host, entryWrap);
      } else if (wrap) {
        // اگر کارت سرصفحه ندارد، دکمه را به‌صورت نواری بالای جدول می‌گذاریم
        // نه روی خود جدول؛ دکمهٔ شناور روی داده‌ها دیده می‌شد و خواندن را مختل می‌کرد.
        host.classList.add("floating");
        wrap.parentNode?.insertBefore(host, wrap);
      } else {
        return;
      }
      table.dataset.autoCols = "1";
      // تنظیمات ذخیره‌شده باید از همان بار اول بازگردند، نه فقط وقتی کاربر
      // منوی ستون‌ها را باز کند.
      if (entry.settings.hidden.length || Object.keys(entry.settings.widths).length) {
        apply(table, entry.settings);
      }
      next.push(entry);
      seen.add(table);
    });
    // حذف دکمه‌های جدول‌هایی که دیگر روی صفحه نیستند.
    entriesRef.current.forEach((e) => {
      if (!seen.has(e.table) || !e.host.isConnected) e.host.remove();
    });
    entriesRef.current = next;
  }, [open]);

  useEffect(() => {
    scan();
    let raf = 0;
    const mo = new MutationObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(scan);
    });
    mo.observe(document.body, { childList: true, subtree: true });
    return () => { cancelAnimationFrame(raf); mo.disconnect(); entriesRef.current.forEach((e) => e.host.remove()); };
  }, [scan]);

  useEffect(() => {
    if (!active) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || active.button.contains(t)) return;
      setActive(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setActive(null); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [active]);

  function update(next: AutoSettings) {
    if (!active) return;
    active.settings = next;
    setSettings(next);
    write(active.key, next);
    apply(active.table, next);
  }

  function toggle(i: number) {
    update({ ...settings, hidden: settings.hidden.includes(i) ? settings.hidden.filter((x) => x !== i) : [...settings.hidden, i] });
  }

  function setWidth(i: number, width: number) {
    const widths = { ...settings.widths };
    if (width >= MIN_COL_WIDTH && width <= MAX_COL_WIDTH) widths[String(i)] = Math.round(width);
    else delete widths[String(i)];
    update({ ...settings, widths });
  }

  return (
    <>
      {active && box && createPortal(
        <div ref={panelRef} className="col-menu auto-col-menu" style={box}>
          <div className="col-menu-head"><span>تنظیم ستون‌ها</span><span>{active.labels.length - settings.hidden.length} از {active.labels.length}</span></div>
          <div className="col-menu-sub">ستون‌ها را نمایش/پنهان کنید و در صورت نیاز عرض پیکسلی بدهید؛ خالی = خودکار.</div>
          {active.labels.map((label, i) => (
            <div className="col-row" key={`${label}-${i}`}>
              <label className="col-pick">
                <input type="checkbox" checked={!settings.hidden.includes(i)} onChange={() => toggle(i)} />
                <span>{label}</span>
              </label>
              <span className="col-width">
                <WidthInput value={settings.widths[String(i)]} onCommit={(w) => setWidth(i, w)} />
                <small>px</small>
              </span>
            </div>
          ))}
          <div className="col-actions">
            <button type="button" onClick={() => update({ ...settings, hidden: [] })}><RotateCcw size={11} /> نمایش همه</button>
            <button type="button" onClick={() => update({ ...settings, widths: {} })}><RotateCcw size={11} /> عرض پیش‌فرض</button>
            <button type="button" onClick={() => setActive(null)}>بستن</button>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
