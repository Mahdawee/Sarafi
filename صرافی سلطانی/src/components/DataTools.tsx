import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, ArrowUpDown, Columns3, Download, FileSpreadsheet, Printer, RotateCcw } from "lucide-react";
import { exportCsv, exportExcel } from "../lib/csv";
import { t } from "../i18n/runtime";

/* ------------------------------------------------------------------ */
/* ستون‌های قابل تنظیم                                                */
/* ------------------------------------------------------------------ */
const COL_KEY = "soltani.columns.v1";

function loadHidden(page: string): number[] {
  try {
    const all = JSON.parse(localStorage.getItem(COL_KEY) || "{}");
    return Array.isArray(all[page]) ? all[page].filter((n: any) => Number.isInteger(n)) : [];
  } catch { return []; }
}

export function useColumnVisibility(page: string) {
  const [hidden, setHidden] = useState<number[]>(() => loadHidden(page));
  useEffect(() => {
    try {
      const all = JSON.parse(localStorage.getItem(COL_KEY) || "{}");
      all[page] = hidden;
      localStorage.setItem(COL_KEY, JSON.stringify(all));
    } catch { /* ignore */ }
  }, [hidden, page]);
  const toggle = useCallback((i: number) => {
    setHidden((prev) => prev.includes(i) ? prev.filter((x) => x !== i) : [...prev, i]);
  }, []);
  return { hidden, setHidden, toggle, reset: () => setHidden([]), showAll: () => setHidden([]) };
}

export function ColumnHider({ scopeRef, hidden }: {
  scopeRef: React.RefObject<HTMLElement | null>; hidden: number[];
}) {
  useEffect(() => {
    const root = scopeRef.current;
    if (!root) return;
    const apply = () => {
      root.querySelectorAll<HTMLTableRowElement>("table.tbl tr").forEach((tr) => {
        if (tr.querySelector("[colspan]")) return;
        Array.from(tr.children).forEach((cell, i) => {
          cell.classList.toggle("row-hidden", hidden.includes(i));
        });
      });
    };
    apply();
    const mo = new MutationObserver(apply);
    mo.observe(root, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [scopeRef, hidden]);
  return null;
}

export function ColumnMenu({ labels, hidden, onToggle, onReset }: {
  labels: string[]; hidden: number[]; onToggle: (i: number) => void; onReset: () => void;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const [box, setBox] = useState<{ top: number; left: number } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const place = useCallback(() => {
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    setBox({
      top: r.bottom + 6,
      left: Math.max(6, Math.min(r.left, window.innerWidth - 246)),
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
      <button ref={btnRef} type="button" className="btn btn-sm btn-ghost" onClick={() => setOpen((v) => !v)}>
        <Columns3 size={13} /> ستون‌ها {hidden.length ? <span className="col-count">{hidden.length}</span> : null}
      </button>
      {open && box && createPortal(
        <div ref={panelRef} className="col-menu" style={box}>
          <div className="col-menu-head"><span>نمایش ستون‌ها</span><span>{labels.length - hidden.length} از {labels.length}</span></div>
          {labels.map((label, i) => (
            <label key={`${label}-${i}`}>
              <input type="checkbox" checked={!hidden.includes(i)} onChange={() => onToggle(i)} />
              <span>{t(label)}</span>
            </label>
          ))}
          <div className="col-actions">
            <button type="button" onClick={onReset}><RotateCcw size={11} /> نمایش همه</button>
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
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  const na = Number(String(a).replace(/,/g, ""));
  const nb = Number(String(b).replace(/,/g, ""));
  if (!Number.isNaN(na) && !Number.isNaN(nb) && String(a).trim() !== "" && String(b).trim() !== "") return na - nb;
  return String(a).localeCompare(String(b), "fa");
}

export function useSortable<T>(rows: T[], initialKey = "") {
  const [sort, setSort] = useState<SortState>({ key: initialKey, dir: "asc" });
  const toggle = useCallback((key: string) => {
    setSort((s) => s.key === key
      ? { key, dir: s.dir === "asc" ? "desc" : "asc" }
      : { key, dir: "asc" });
  }, []);
  const sorted = useMemo(() => {
    if (!sort.key) return rows;
    const copy = [...rows];
    copy.sort((a: any, b: any) => {
      const v = cmp(a?.[sort.key], b?.[sort.key]);
      return sort.dir === "asc" ? v : -v;
    });
    return copy;
  }, [rows, sort]);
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
      {showPrint && <button type="button" className="btn btn-sm" onClick={() => window.print()} title="چاپ همین جدول"><Printer size={13} /> چاپ</button>}
      <button type="button" className="btn btn-sm" onClick={csv} title="خروجی CSV از ستون‌های نمایش‌داده‌شده"><Download size={13} /> CSV</button>
      <button type="button" className="btn btn-sm" onClick={xls} title="خروجی Excel با سربرگ صرافی"><FileSpreadsheet size={13} /> Excel</button>
    </span>
  );
}
