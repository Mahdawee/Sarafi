import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, ArrowUpDown, Columns3, Download, FileSpreadsheet, Printer, RotateCcw } from "lucide-react";
import { exportCsv, exportExcel } from "../lib/csv";
import { printPage } from "../lib/print";
import { t } from "../i18n/runtime";
import { MAX_COL_WIDTH, MIN_COL_WIDTH, WidthInput } from "./WidthInput";
import { compareValues } from "../lib/sortValue";

/* ------------------------------------------------------------------ */
/* ستون‌های قابل تنظیم                                                */
/* ------------------------------------------------------------------ */
const COL_KEY = "soltani.columns.v2";
const OLD_COL_KEY = "soltani.columns.v1";

type ColumnSettings = { hidden: number[]; widths: Record<string, number> };

function readStore(key: string): any {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "{}");
    return value && typeof value === "object" ? value : {};
  } catch { return {}; }
}


/**
 * عرض پیکسلی را روی سلول اعمال می‌کند و عرض اصلیِ inline را برای بازگردانی
 * نگه می‌دارد. min-width قدیمی (که بعضی جدول‌ها/مرورگرها از خودشان می‌گذارند)
 * پاک می‌شود؛ وگرنه ستون هرگز کوچک‌تر از آن نمی‌شود و اسکرول افقی می‌ماند.
 */
export function applyColumnWidth(el: HTMLElement, width?: number) {
  if (!("colBaseW" in el.dataset)) el.dataset.colBaseW = el.style.width;
  if (!("colBaseMinW" in el.dataset)) el.dataset.colBaseMinW = el.style.minWidth;
  if (!("colBaseMaxW" in el.dataset)) el.dataset.colBaseMaxW = el.style.maxWidth;
  if (width) {
    el.style.width = `${width}px`;
    el.style.minWidth = "0";
    el.style.maxWidth = "none";
  } else {
    el.style.width = el.dataset.colBaseW || "";
    el.style.minWidth = el.dataset.colBaseMinW || "";
    el.style.maxWidth = el.dataset.colBaseMaxW || "";
  }
}

/**
 * اعمال مشترک «پنهان‌کردن ستون» و «عرض ستون» روی یک جدول.
 *
 * چرا DOM؟ چون جدول‌ها در همهٔ صفحه‌ها با ستون‌های شرطی و colspanهای متفاوت
 * رندر می‌شوند؛ همین تابع هم منوی صفحه‌های اصلی و هم منوی عمومی AutoColumns
 * را تغذیه می‌کند تا رفتار همه‌جا یکی باشد.
 *
 * - `colgroup` هنگام مدیریت پنهان می‌شود؛ وگرنه <col>های باقی‌مانده یک ستون
 *   خالی در انتهای جدول می‌سازند و «پنهان‌شدن» به جابه‌جایی/فضای خالی تبدیل می‌شود.
 * - با هر عرض دستی، جدول fixed می‌شود تا محتوا عرض انتخابی را باز نکند.
 * - `adjustSpans` برای جدول‌هایی است که خودشان ستون‌های پنهان را از JSX حذف
 *   نمی‌کنند (منوی عمومی)؛ در صفحه‌هایی که footer خودش colspan را حساب می‌کند
 *   خاموش می‌ماند تا دوباره کم نشود.
 */
export function applyTableColumns(
  table: HTMLTableElement,
  hidden: number[],
  widths: Record<string, number>,
  options: { adjustSpans?: boolean; markManaged?: boolean } = {},
) {
  const headRow = table.tHead?.rows[table.tHead.rows.length - 1];
  if (!headRow) return;
  const widthKeys = Object.keys(widths);
  const managed = hidden.length > 0 || widthKeys.length > 0;
  const adjustSpans = options.adjustSpans !== false;

  if (options.markManaged !== false) table.dataset.colManaged = "1";
  table.classList.toggle("cols-sized", widthKeys.length > 0);
  table.classList.toggle("cols-adjusted", managed);

  // <colgroup> قدیمی هم ستون‌های پنهان را نگه می‌دارد؛ در حالت مدیریت‌شده
  // آن را کنار می‌گذاریم و عرض/پنهان‌سازی را روی سلول‌ها اعمال می‌کنیم.
  table.querySelectorAll<HTMLTableColElement>("colgroup").forEach((group) => {
    if (!("colBaseDisplay" in group.dataset)) group.dataset.colBaseDisplay = group.style.display;
    group.style.display = managed ? "none" : (group.dataset.colBaseDisplay || "");
  });

  Array.from(table.rows).forEach((tr) => {
    const hasSpan = !!tr.querySelector("[colspan]");
    // صفحه‌هایی که footer را خودشان با hidden هماهنگ می‌کنند نباید دوباره
    // colspan را کم کنند.
    if (hasSpan && !adjustSpans) return;
    let index = 0;
    Array.from(tr.cells).forEach((cell) => {
      if (!("colBaseSpan" in cell.dataset)) cell.dataset.colBaseSpan = String(cell.colSpan || 1);
      const baseSpan = Math.max(1, Number(cell.dataset.colBaseSpan) || 1);
      let remaining = baseSpan;
      if (adjustSpans) {
        const hiddenInside = hidden.filter((i) => i >= index && i < index + baseSpan).length;
        remaining = baseSpan - hiddenInside;
        cell.colSpan = Math.max(1, remaining);
      }
      const isHidden = adjustSpans ? remaining <= 0 : (baseSpan === 1 && hidden.includes(index));
      cell.classList.toggle("row-hidden", isHidden);
      if (baseSpan === 1) applyColumnWidth(cell as HTMLElement, widths[String(index)]);
      index += baseSpan;
    });
  });
}

type LayoutMigration = { flag: string; map: Record<number, number | undefined> };

// حذف سه ستون تکراری/بی‌مصرف از جدول حواله‌ها ایندکس ستون‌های بعدی را جابه‌جا
// می‌کند؛ تنظیمات ذخیره‌شدهٔ نسخهٔ قبلی باید یک‌بار ترجمه شود تا پنهان/عرض
// روی ستون اشتباه نیفتد.
const LAYOUT_MIGRATIONS: Record<string, LayoutMigration> = {
  "rec-hawala": {
    flag: "recHawalaColumns2026",
    map: {
      0: 0, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, 11: 11,
      12: 12, 13: 13, 14: 14, 15: undefined, 16: 15, 17: undefined, 18: undefined,
      19: 16, 20: 17, 21: 18, 22: 19, 23: 20,
    },
  },
  "sent-hawala": {
    flag: "sentHawalaColumns2026",
    map: {
      0: 0, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, 11: 11,
      12: 12, 13: 13, 14: 14, 15: undefined, 16: 15, 17: 16, 18: 17, 19: 18,
    },
  },
};

function loadSettings(page: string): ColumnSettings {
  const all = readStore(COL_KEY);
  const value = all?.[page];
  let settings: ColumnSettings;
  if (value && !Array.isArray(value)) {
    settings = {
      hidden: Array.isArray(value.hidden) ? value.hidden.filter((n: any) => Number.isInteger(n)) : [],
      widths: value.widths && typeof value.widths === "object" ? value.widths : {},
    };
  } else {
    // مهاجرت از نسخهٔ قدیمی که فقط ستون‌های پنهان را ذخیره می‌کرد.
    const old = readStore(OLD_COL_KEY);
    settings = { hidden: Array.isArray(old?.[page]) ? old[page].filter((n: any) => Number.isInteger(n)) : [], widths: {} };
  }

  const migration = LAYOUT_MIGRATIONS[page];
  const flags = all?.__layout && typeof all.__layout === "object" ? all.__layout : {};
  if (migration && !flags[migration.flag]) {
    const hidden = settings.hidden
      .map((i) => migration.map[i])
      .filter((i): i is number => typeof i === "number");
    const widths: Record<string, number> = {};
    Object.entries(settings.widths).forEach(([key, width]) => {
      const to = migration.map[Number(key)];
      if (typeof to === "number") widths[String(to)] = width;
    });
    settings = { hidden, widths };
    all[page] = settings;
    all.__layout = { ...flags, [migration.flag]: true };
    try { localStorage.setItem(COL_KEY, JSON.stringify(all)); } catch { /* ignore */ }
  }
  return settings;
}

function saveSettings(page: string, settings: ColumnSettings) {
  try {
    const all = readStore(COL_KEY);
    all[page] = settings;
    localStorage.setItem(COL_KEY, JSON.stringify(all));
  } catch { /* ignore */ }
}

export function useColumnVisibility(page: string) {
  const [store, setStore] = useState<{ page: string; settings: ColumnSettings }>(() => ({ page, settings: loadSettings(page) }));
  // اگر کلید صفحه/جدول عوض شود (مثلاً تب یا نوع مشتری)، تنظیمات همان جدول بارگذاری می‌شود.
  if (store.page !== page) setStore({ page, settings: loadSettings(page) });
  const settings = store.settings;
  const setSettings = useCallback((update: ColumnSettings | ((prev: ColumnSettings) => ColumnSettings)) => {
    setStore((prev) => ({ page: prev.page, settings: typeof update === "function" ? update(prev.settings) : update }));
  }, []);
  useEffect(() => { if (store.page === page) saveSettings(page, store.settings); }, [store, page]);
  const toggle = useCallback((i: number) => {
    setSettings((prev) => ({
      ...prev,
      hidden: prev.hidden.includes(i) ? prev.hidden.filter((x) => x !== i) : [...prev.hidden, i],
    }));
  }, []);
  const setWidth = useCallback((i: number, width: number) => {
    setSettings((prev) => {
      const widths = { ...prev.widths };
      if (Number.isFinite(width) && width >= MIN_COL_WIDTH && width <= MAX_COL_WIDTH) widths[String(i)] = Math.round(width);
      else delete widths[String(i)];
      return { ...prev, widths };
    });
  }, []);
  const resetWidths = useCallback(() => setSettings((prev) => ({ ...prev, widths: {} })), []);
  const reset = useCallback(() => setSettings({ hidden: [], widths: {} }), []);
  return {
    hidden: settings.hidden, widths: settings.widths, toggle, reset, setWidth, resetWidths,
    setHidden: (hidden: number[]) => setSettings((prev) => ({ ...prev, hidden })),
    showAll: () => setSettings((prev) => ({ ...prev, hidden: [] })),
  };
}

export function ColumnHider({ scopeRef, hidden, widths = {} }: {
  scopeRef: React.RefObject<HTMLElement | null>; hidden: number[]; widths?: Record<string, number>;
}) {
  useEffect(() => {
    const root = scopeRef.current;
    if (!root) return;
    const apply = () => {
      root.querySelectorAll<HTMLTableElement>("table.tbl").forEach((table) => {
        // صفحه‌هایی که footer را خودشان با hidden هماهنگ می‌کنند
        // (مثل حواله‌ها) با data-span-managed علامت خورده‌اند.
        applyTableColumns(table, hidden, widths, { adjustSpans: table.dataset.spanManaged !== "1" });
      });
    };
    apply();
    // React در هر جستجو/صفحه‌بندی صدها سلول را عوض می‌کند؛ اعمال دوبارهٔ
    // کلاس‌ها را به یک فریم بعد موکول می‌کنیم تا چند بار پشت‌سرهم اجرا نشود.
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; apply(); });
    };
    const mo = new MutationObserver(schedule);
    mo.observe(root, { childList: true, subtree: true });
    return () => { cancelAnimationFrame(frame); mo.disconnect(); };
  }, [scopeRef, hidden, widths]);
  return null;
}

export function ColumnMenu({ labels, hidden, onToggle, onReset, widths = {}, onWidth, onResetWidths }: {
  labels: string[]; hidden: number[]; onToggle: (i: number) => void; onReset: () => void;
  widths?: Record<string, number>; onWidth?: (i: number, width: number) => void; onResetWidths?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const [box, setBox] = useState<{ top: number; left: number } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const place = useCallback(() => {
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    setBox({
      top: Math.max(6, Math.min(r.bottom + 6, window.innerHeight - 426)),
      left: Math.max(6, Math.min(r.left, window.innerWidth - 326)),
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    place();
    const fn = () => place();
    window.addEventListener("resize", fn);
    window.addEventListener("scroll", fn, true);
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", esc);
    const outside = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", outside);
    return () => {
      window.removeEventListener("resize", fn);
      window.removeEventListener("scroll", fn, true);
      document.removeEventListener("keydown", esc);
      document.removeEventListener("mousedown", outside);
    };
  }, [open, place]);

  return (
    <>
      <button ref={btnRef} type="button" className="btn btn-sm col-menu-btn" onClick={() => setOpen((v) => !v)}
        title="نمایش، پنهان‌سازی و عرض ستون‌ها" aria-expanded={open}>
        <Columns3 size={14} /> <span className="col-menu-text">تنظیم ستون‌ها</span> {hidden.length ? <span className="col-count">{hidden.length}</span> : null}
      </button>
      {open && box && createPortal(
        <div ref={panelRef} className="col-menu" style={box}>
          <div className="col-menu-head"><span>تنظیم ستون‌ها</span><span>{labels.length - hidden.length} از {labels.length}</span></div>
          <div className="col-menu-sub">برای عرض هر ستون، عدد پیکسلی وارد کنید؛ خالی = عرض خودکار.</div>
          {labels.map((label, i) => (
            <div className="col-row" key={`${label}-${i}`}>
              <label className="col-pick">
                <input type="checkbox" checked={!hidden.includes(i)} onChange={() => onToggle(i)} />
                <span>{t(label)}</span>
              </label>
              {onWidth && (
                <span className="col-width" onClick={(e) => e.stopPropagation()}>
                  <WidthInput value={widths[String(i)]} onCommit={(w) => onWidth(i, w)} />
                  <small>px</small>
                </span>
              )}
            </div>
          ))}
          <div className="col-actions">
            <button type="button" onClick={onReset}><RotateCcw size={11} /> نمایش همه</button>
            {onResetWidths && <button type="button" onClick={onResetWidths}><RotateCcw size={11} /> عرض پیش‌فرض</button>}
            <button type="button" onClick={() => setOpen(false)}>بستن</button>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* مرتب‌سازی ستون‌ها                                                  */
/* ------------------------------------------------------------------ */
export type SortState = { key: string; dir: "asc" | "desc" };

function cmp(a: any, b: any): number {
  return compareValues(a, b);
}

export function useTableSort(initialKey = "", initialDir: "asc" | "desc" = "asc") {
  const [sort, setSort] = useState<SortState>({ key: initialKey, dir: initialDir });
  const toggle = useCallback((key: string) => {
    setSort((s) => s.key === key
      ? { key, dir: s.dir === "asc" ? "desc" : "asc" }
      : { key, dir: "asc" });
  }, []);
  return { sort, toggle };
}

export function useSortable<T>(rows: T[], initialKey = "", options: { remote?: boolean } = {}) {
  const { sort, toggle } = useTableSort(initialKey);
  const sorted = useMemo(() => {
    // در حالت remote خودِ پایگاه‌داده کل نتیجه را مرتب می‌کند تا ترتیب
    // شماره‌ها/مبلغ‌ها میان صفحه‌ها هم درست باشد، نه فقط داخل یک صفحه.
    if (options.remote || !sort.key) return rows;
    const copy = [...rows];
    copy.sort((a: any, b: any) => {
      const v = cmp(a?.[sort.key], b?.[sort.key]);
      return sort.dir === "asc" ? v : -v;
    });
    return copy;
  }, [rows, sort, options.remote]);
  return { rows: sorted, sort, toggle };
}

export function SortTh({ label, col, sort, onSort, className, style, align }: {
  label: React.ReactNode; col: string; sort: SortState; onSort: (col: string) => void;
  className?: string; style?: React.CSSProperties; align?: "start" | "center" | "end";
}) {
  const active = sort.key === col;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <th className={`sortable ${active ? "active" : ""} ${className || ""}`} style={{ textAlign: align, ...style }}
      onClick={() => onSort(col)} tabIndex={0} title="برای مرتب‌سازی کلیک کنید"
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSort(col); } }}
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      {typeof label === "string" ? t(label) : label}<span className="sort-ico"><Icon size={11} /></span>
    </th>
  );
}

/* ------------------------------------------------------------------ */
/* خروجی سریع از جدول جاری                                            */
/* ------------------------------------------------------------------ */
type Matrix = { cols: string[]; rows: string[][] };

function readTable(table: HTMLTableElement): Matrix {
  const headRow = table.tHead?.rows[table.tHead.rows.length - 1];
  if (!headRow) return { cols: [], rows: [] };
  const keep: number[] = [];
  Array.from(headRow.cells).forEach((th, i) => {
    if (th.classList.contains("row-hidden")) return;
    const label = (th.textContent || "").trim();
    if (/^(عملیات|عملیه|أعمال)$/.test(label)) return;
    keep.push(i);
  });
  const cols = keep.map((i) => (headRow.cells[i]?.textContent || "").trim());
  const rows: string[][] = [];
  Array.from(table.tBodies).forEach((tb) => {
    Array.from(tb.rows).forEach((tr) => {
      if (tr.querySelector("[colspan]")) return;
      const cells = Array.from(tr.cells);
      const isAction = (c: HTMLTableCellElement) => c.classList.contains("tbl-act") || !!c.querySelector(".act, button.act");
      const vals = keep.map((i) => {
        const c = cells[i];
        if (!c || c.classList.contains("row-hidden") || isAction(c)) return "";
        return (c.textContent || "").replace(/\s+/g, " ").trim();
      });
      if (vals.some(Boolean)) rows.push(vals);
    });
  });
  return { cols, rows };
}

export function ExportTools({ scopeRef, filename, title, showPrint = true }: {
  scopeRef: React.RefObject<HTMLElement | null>; filename: string; title: string; showPrint?: boolean;
}) {
  function grab(): Matrix | null {
    const table = scopeRef.current?.querySelector<HTMLTableElement>("table.tbl");
    if (!table) return null;
    return readTable(table);
  }
  function csv() {
    const m = grab(); if (!m || !m.cols.length) return;
    exportCsv(filename, m.cols.map((c, i) => ({ key: String(i), title: c })), m.rows.map((r) => {
      const o: Record<string, string> = {}; r.forEach((v, i) => { o[String(i)] = v; }); return o;
    }));
  }
  function xls() {
    const m = grab(); if (!m || !m.cols.length) return;
    exportExcel(filename, m.cols.map((c, i) => ({ key: String(i), title: c })), m.rows.map((r) => {
      const o: Record<string, string> = {}; r.forEach((v, i) => { o[String(i)] = v; }); return o;
    }), title);
  }
  return (
    <span className="export-tools">
      {showPrint && <button type="button" className="btn btn-sm" onClick={() => printPage({ title, scope: scopeRef.current })} title="چاپ همین جدول"><Printer size={13} /> چاپ</button>}
      <button type="button" className="btn btn-sm" onClick={csv} title="خروجی CSV از ستون‌های نمایش‌داده‌شده"><Download size={13} /> CSV</button>
      <button type="button" className="btn btn-sm" onClick={xls} title="خروجی Excel با سربرگ صرافی"><FileSpreadsheet size={13} /> Excel</button>
    </span>
  );
}
