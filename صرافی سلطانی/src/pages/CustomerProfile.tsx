import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowRight, CalendarDays, ChevronLeft, FileText, Landmark, MapPin, Pencil, Phone,
  Download, Plus, Printer, ReceiptText, Search, ShieldAlert, SlidersHorizontal, Trash2, Wallet,
} from "lucide-react";
import { useApp } from "../state/app";
import { t } from "../i18n/runtime";
import { customerTypeLabel, customerTypeOptions, isRepCustomerType } from "../lib/customerTypes";
import { searchSql } from "../lib/search";
import { useAsync, useTablePageSize } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { all, first } from "../db/database";
import { customerBalances } from "../db/queries";
import { currencies, customerAccountExists, deleteStatementDocument, setOpeningBalance, toUsd } from "../db/accounting";
import { updateRow, toNum } from "../db/util";
import {
  DateText, Empty, ErrorBox, Field, Loading, Modal, Money, Pagination, SearchInput, Tabs, useToast, UserCell,
  DatePicker,
} from "../components/ui";
import { fmt, num } from "../lib/format";
import { exportCsv, exportExcel } from "../lib/csv";
import { ColumnHider, ColumnMenu, SortTh, useColumnVisibility, useSortable } from "../components/DataTools";
import { formatCalendarTime, toJalaliLong, todayJalali } from "../lib/jalali";
import { LetterheadBlock, LetterheadFooter } from "../components/Letterhead";
import { getLetterhead } from "../lib/letterhead";
import { todaySql } from "../db/util";
import { StatementEditModal, type StatementEditTarget } from "../components/StatementEdit";

/** لینک ذخیره‌شدهٔ هر قید استیتمنت را به معاملهٔ قابل ویرایش همان ردیف برمی‌گرداند. */
function statementEditTarget(row: any): StatementEditTarget | null {
  const raw = String(row?.link || "").trim();
  const m = raw.match(/^(sent_hawala|recieved_hawala|journal|exchange|transactions|cheques|expenses)\/edit\/([^/?#]+)/);
  const names: Record<string, StatementEditTarget["module"]> = {
    "Sent Hawala": "sent_hawala", "Rec Hawala": "recieved_hawala", "Journal": "journal",
    "Exchange": "exchange", "Transaction": "transactions", "Cheque": "cheques", "Expense": "expenses",
  };
  const module = m ? m[1] as StatementEditTarget["module"] : names[String(row?.module_name || "")];
  const uid = m ? decodeURIComponent(m[2]) : String(row?.module_uid || "");
  if (!module || !uid) return null;
  return { module, uid, link: raw };
}

const MARK_COLORS = [
  { value: "#ffffff", label: "بدون رنگ" },
  { value: "#ef4444", label: "سرخ" },
  { value: "#f59e0b", label: "نارنجی" },
  { value: "#22c55e", label: "سبز" },
  { value: "#3b82f6", label: "آبی" },
  { value: "#a855f7", label: "بنفش" },
  { value: "#64748b", label: "خاکی" },
];
function markColor(v?: string | null) {
  return MARK_COLORS.find((c) => c.value === (v || "#ffffff")) || MARK_COLORS[0];
}
function markTint(v?: string | null) {
  const hex = (v || "").replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(hex)) return undefined;
  const n = parseInt(hex, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, .20)`;
}


export default function CustomerProfile() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { revision, refresh, currencies: ccys } = useApp();
  const toast = useToast();
  const memoryKey = `customer-${id || "none"}`;
  const [tab, setTab] = usePageMemory(`${memoryKey}.tab`, "statement");
  const [currency, setCurrency] = usePageMemory(`${memoryKey}.currency`, () => searchParams.get("currency") || "", { reset: searchParams.has("currency") });
  const [module, setModule] = usePageMemory(`${memoryKey}.module`, "");
  const [from, setFrom] = usePageMemory(`${memoryKey}.from`, "");
  const [to, setTo] = usePageMemory(`${memoryKey}.to`, "");
  const [kw, setKw] = usePageMemory(`${memoryKey}.kw`, "");
  const [direction, setDirection] = usePageMemory(`${memoryKey}.direction`, "");
  const tableScope = useRef<HTMLDivElement>(null);
  const colLabels = ["#", "تاریخ", "تفصیلات", "جمع", "بنام", "مانده حساب", "ملاحظہ شد", "رنگ", "عملیات"];
  const cols = useColumnVisibility(`customer-statement-${id}`);
  const [page, setPage] = usePageMemory(`${memoryKey}.page`, 1);
  const [pageSize, setPageSize] = useTablePageSize();
  const [toolsOpen, setToolsOpen] = useState(false);
  const [openOB, setOpenOB] = useState(false);
  const activeFilters = [currency, module, from, to, kw, direction].filter(Boolean).length;
  const [openEdit, setOpenEdit] = useState(false);
  const [editTarget, setEditTarget] = useState<StatementEditTarget | null>(null);
  // برای چاپ، همهٔ ردیف‌ها فقط در همان لحظه رندر می‌شوند؛ در حالت عادی فقط صفحهٔ جاری.
  const [printAll, setPrintAll] = useState(false);
  useEffect(() => {
    const before = () => flushSync(() => setPrintAll(true));
    const after = () => setPrintAll(false);
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, []);

  const { data: customer, loading, error, reload } = useAsync(async () => {
    const c = await first<any>(`SELECT * FROM customers WHERE uid=?`, [id]);
    return c;
  }, [id, revision]);

  const { data: balances } = useAsync(() => customerBalances(id), [id, revision]);
  const { data: rows, loading: loadingRows, reload: reloadRows } = useAsync(async () => {
    const where = ["customer=?", "COALESCE(hide,'no')<>'yes'"];
    const p: any[] = [id];
    if (currency) { where.push("currency=?"); p.push(currency); }
    if (module) { where.push("module_name=?"); p.push(module); }
    if (from) { where.push("statement_date >= ?"); p.push(from); }
    if (to) { where.push("statement_date <= ?"); p.push(to); }
    if (kw) {
      // مبلغ (جمع/بنام)، تاریخ، شماره حواله/سند و ارز هم بخشی از جستجو هستند؛
      // قبلاً فقط شرح و نام ماژول گشته می‌شد و جستجوی عدد نتیجه نداشت.
      const clause = searchSql([
        "description", "module_name", "debit", "credit", "statement_date", "sorting_date_time",
        "currency", "currency_name", "currency_symbol", "entry_type", "sender", "receiver",
        "hawala", "send_amount", "rec_amount", "rate", "province", "module_details", "remarks",
        "uid", "cross_check_id", "link", "check_status", "user_name", "customer_name",
      ], kw, p);
      if (clause) where.push(clause);
    }
    if (direction === "credit") where.push("CAST(credit AS REAL) > 0");
    if (direction === "debit") where.push("CAST(debit AS REAL) > 0");
    const list = await all<any>(`SELECT * FROM statement WHERE ${where.join(" AND ")} ORDER BY statement_date ASC, sorting_date_time ASC, id ASC`, p);
    const cmap = new Map((await currencies()).map((c) => [c.uid, c]));
    return list.map((r) => ({ ...r, ccy: cmap.get(r.currency) }));
  }, [id, currency, module, from, to, kw, direction, revision]);

  // مانده پیش از «از تاریخ» تا ستون مانده حساب در بازه‌های فیلترشده هم درست باشد.
  // قرارداد این صفحه مانند Mastersoft: credit (جمع) − debit (بنام) یعنی ماندهٔ
  // مالی مشتری نزد صرافی؛ منفی = مشتری مقروض. ستون‌های «جمع» و «بنام» هم همین
  // جهت را نشان می‌دهند. (queries.ts عمداً «net» را به معنای قرض مشتری برمی‌گرداند
  // و برای همین در داشبورد و پاپ‌آپ بیلانس با -net نمایش داده می‌شود.)
  const { data: priorBalance } = useAsync(async () => {
    if (!from) return 0;
    const where = ["customer=?", "statement_date < ?", "COALESCE(hide,'no')<>'yes'"];
    const p: any[] = [id, from];
    if (currency) { where.push("currency=?"); p.push(currency); }
    const r = await first<{ n: number }>(
      `SELECT COALESCE(SUM(CAST(credit AS REAL)-CAST(debit AS REAL)),0) AS n FROM statement WHERE ${where.join(" AND ")}`, p
    );
    return toNum(r?.n);
  }, [id, currency, from, revision]);

  function changeCurrency(v: string) {
    setCurrency(v);
    const next = new URLSearchParams(searchParams);
    if (v) next.set("currency", v); else next.delete("currency");
    setSearchParams(next, { replace: true });
  }

  async function setMark(row: any, color: string) {
    try {
      await updateRow("statement", row.id, { color_code_statement: color === "#ffffff" ? "" : color });
      await reloadRows();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  async function setChecked(row: any, yes: boolean) {
    try {
      await updateRow("statement", row.id, { check_status: yes ? "yes" : "no" });
      await reloadRows();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  /** حذف واقعی سند این ردیف (از ماژول اصلی و استیتمنت)، با تأیید صریح. */
  async function deleteRow(row: any) {
    const target = statementEditTarget(row);
    if (!target) {
      toast.push("این ردیف به سندی وصل نیست و از اینجا حذف نمی‌شود", "error");
      return;
    }
    const amount = toNum(row.credit) ? `جمع ${fmt(row.credit)}` : `بنام ${fmt(row.debit)}`;
    const ok = confirm(
      `سند «${row.module_name || "—"}» (${amount}) حذف شود؟\n\n` +
      "همهٔ ردیف‌های این سند از استیتمنت و از ماژول اصلی پاک می‌شوند و ماندهٔ مشتری‌ها به‌روز می‌شود. این کار برگشت‌پذیر نیست."
    );
    if (!ok) return;
    try {
      await deleteStatementDocument(target.module, target.uid);
      await reloadRows();
      refresh();
      toast.push("سند حذف شد", "success");
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  const defaultCurrency = useMemo(() => {
    const b = (balances || []).find((x) => Math.abs(x.net) > 0);
    return b?.uid || ccys.find((c) => c.is_high)?.uid || ccys[0]?.uid || "";
  }, [balances, ccys]);

  useEffect(() => { const c = searchParams.get("currency"); if (c) setCurrency(c); }, [searchParams]);
  useEffect(() => { if (!currency && defaultCurrency) setCurrency(defaultCurrency); }, [defaultCurrency, currency]);

  const displayRows = useMemo(() => {
    let bal = from ? toNum(priorBalance) : 0;
    const out: any[] = [];
    if (from) {
      out.push({
        id: "__prior", uid: "__prior", statement_date: from, sorting_date_time: `${from} 00:00:00`,
        module_name: "Opening Balance", description: "مانده پیش از این تاریخ", debit: "0", credit: "0",
        running: bal, ccy: (ccys || []).find((c: any) => c.uid === currency), isPrior: true,
      });
    }
    for (const r of rows || []) {
      bal += toNum(r.credit) - toNum(r.debit);
      out.push({ ...r, running: bal });
    }
    return out;
  }, [rows, from, priorBalance, currency, ccys]);

  const totals = useMemo(() => {
    return displayRows.reduce((s, r) => ({ d: s.d + toNum(r.debit), c: s.c + toNum(r.credit) }), { d: 0, c: 0 });
  }, [displayRows]);
  // فقط ردیف‌های همان صفحه مرتب می‌شوند؛ ترتیب/ صفحه‌بندی کل استیتمنت
  // دست‌نخورده می‌ماند و ماندهٔ تجمعی هر ردیف هم جابه‌جا نمی‌شود.
  const pages = Math.max(1, Math.ceil(displayRows.length / pageSize));
  const current = Math.min(page, pages);
  const rowStart = (current - 1) * pageSize;
  const rowEnd = rowStart + pageSize;
  const sortedRows = useSortable<any>(displayRows.slice(rowStart, rowEnd));
  const visibleRows = sortedRows.rows;
  const firstVisibleIndex = rowStart;
  useEffect(() => { setPage(1); }, [id, currency, module, from, to, kw, direction, pageSize]);

  const currentCcyName = (ccys || []).find((c: any) => c.uid === currency)?.name || "";
  const ccyTabs = useMemo(() => (ccys || [])
    .filter((c: any) => !c.is_hide)
    .map((c: any) => ({ uid: c.uid, name: c.name, net: (balances || []).find((b) => b.uid === c.uid)?.net || 0 })), [ccys, balances]);

  const netUSD = useMemo(() => {
    return (balances || []).reduce((s, b) => s + b.usd, 0);
  }, [balances]);

  const primary = (balances || []).find((b) => b.uid === currency);
  const balanceNow = displayRows.length ? displayRows[displayRows.length - 1].running : 0;

  async function exportStatement(kind: "csv" | "xls") {
    const columns = [
      { key: "statement_date", title: "تاریخ" },
      { key: "module_name", title: "ماژول" },
      { key: "description", title: "تفصیلات" },
      { key: "credit", title: "جمع" },
      { key: "debit", title: "بنام" },
      { key: "running", title: "مانده حساب" },
      { key: "currency_name", title: "ارز", value: (r: any) => r.ccy?.name || "" },
      { key: "mark", title: "رنگ", value: (r: any) => markColor(r.color_code_statement).label },
      { key: "checked", title: "ملاحظه شد", value: (r: any) => r.check_status === "yes" ? "بلی" : "نه" },
    ];
    const base = `statement-${customer?.account || id}-${todaySql()}`;
    if (kind === "csv") await exportCsv(base, columns, displayRows, { title: "استیتمنت حساب", subtitle: `${name} — حساب ${customer?.account || id}${primary?.name ? ` — ${primary.name}` : ""}` });
    else await exportExcel(base, columns, displayRows, {
      title: "استیتمنت حساب",
      subtitle: `${name} — حساب ${customer?.account || id}${primary?.name ? ` — ${primary.name}` : ""}`,
      footer: getLetterhead().footer,
    });
    toast.push(kind === "csv" ? "خروجی CSV ذخیره شد" : "خروجی Excel ذخیره شد");
  }

  if (error) return <><ErrorBox error={error} onRetry={reload} /></>;
  if (loading || !customer) return <Loading text="بارگیری پروفایل مشتری…" />;

  const name = `${customer.firstname || ""} ${customer.lastname || ""}`.trim() || "(بی‌نام)";
  const type = customer.built_in === "yes" ? "حساب سیستمی" : customerTypeLabel(customer.type);
  const printPhone = String(customer.phone || "").trim();
  const printAddress = String(customer.address || "").trim();
  const hasPhone = !!printPhone && printPhone !== "0";
  const hasAddress = !!printAddress && printAddress !== "0";
  const printPeriod = from && to ? `از ${toJalaliLong(from)} تا ${toJalaliLong(to)}`
    : from ? `از ${toJalaliLong(from)}` : to ? `تا ${toJalaliLong(to)}` : "";

  return (
    <>
      <div className="no-print" style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
        <button className="btn btn-sm" onClick={() => navigate("/customers")}><ArrowRight size={14} /> مشتریان</button>
        <span style={{ color: "var(--muted-2)", fontSize: 11 }}>پروفایل و استیتمنت</span>
      </div>

      <div className="customer-hero" style={{ marginBottom: 16 }}>
        <div className="top">
          <div className="hero-account" dir="ltr">{customer.account ?? "—"}</div>
          <div style={{ minWidth: 0 }}>
            <h2>{name}</h2>
            <div className="meta">
              {type} · حساب #{customer.account ?? "—"} · {customer.phone || t("بدون تلیفون")}
            </div>
            <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
              {customer.type_h_k === "k" && <span className="chip gold">حقوقی</span>}
              {customer.status === "archived"
                ? <span className="chip gray">آرشیو</span>
                : customer.is_temporary === "yes" ? <span className="chip amber">متفرقه</span> : null}
              {customer.danger_grade && customer.danger_grade !== "low" && <span className="chip red"><ShieldAlert size={11} /> خطر {customer.danger_grade}</span>}
              <span className="chip green">فعال</span>
            </div>
          </div>
          <div className="close" style={{ marginRight: "auto", display: "flex", gap: 6 }}>
            <button className="btn btn-sm" onClick={() => setOpenEdit(true)}><Pencil size={14} /> ویرایش</button>
            <button className="btn btn-sm" onClick={() => window.print()}><Printer size={14} /> چاپ</button>
            <button className="btn btn-sm btn-gold" onClick={() => navigate(`/journal?new=1&account=${customer.uid}`)}><Plus size={14} /> ژورنال</button>
          </div>
        </div>
        <div className="balances">
          <div><span>مانده خالص (معادل دالر)</span><b className={netUSD >= 0 ? "pos" : "neg"} dir="ltr">{netUSD >= 0 ? "+" : "−"}${fmt(Math.abs(netUSD))}</b></div>
          {(balances || []).filter((b) => Math.abs(b.net) > 0).slice(0, 4).map((b) => (
            <div key={b.uid} role="button" tabIndex={0} title="نمایش استیتمنت این ارز"
              onClick={() => changeCurrency(b.uid)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); changeCurrency(b.uid); } }}>
              <span>{b.name} — {b.net >= 0 ? "بنام" : "جمع"}</span>
              <b className={b.net >= 0 ? "pos" : "neg"} dir="ltr">{fmt(Math.abs(b.net))}</b>
            </div>
          ))}
          {!balances?.length && <div><span>مانده</span><b>۰</b></div>}
        </div>
      </div>

      <div className="card stmt-card">
        <div className="card-head" style={{ paddingBottom: 0, borderBottom: 0 }}>
          <Tabs value={tab} onChange={setTab} tabs={[
            { id: "statement", label: "استیتمنت حساب" },
            { id: "info", label: "معلومات مشتری" },
            { id: "balances", label: "ماندهٔ همهٔ ارزها" },
          ]} />
        </div>

        {tab === "statement" && (
          <>
            <div className="stmt-screen">
            <div className="stmt-compact-bar">
              <button type="button" className={`btn btn-sm ${toolsOpen ? "btn-primary" : ""}`} onClick={() => setToolsOpen((v) => !v)}>
                <SlidersHorizontal size={14} /> فلتر و ابزار
                {activeFilters > 0 && <span className="chip blue" style={{ height: 18, padding: "0 5px" }}>{activeFilters.toLocaleString("fa-AF")}</span>}
              </button>
              <span className="stmt-compact-meta">
                {displayRows.length.toLocaleString("fa-AF")} قید · مانده <b dir="ltr">{fmt(Math.abs(balanceNow))}{balanceNow < 0 ? "-" : ""}</b> {currentCcyName || ""}
              </span>
              <button className="btn btn-sm" onClick={() => setOpenOB(true)}><Wallet size={14} /> ماندهٔ افتتاحیه</button>
            </div>
            {toolsOpen && (
            <div className="toolbar stmt-toolbar">
              <div className="stmt-filter" style={{ minWidth: 180 }}>
                <label>کلیدواژه</label>
                <SearchInput value={kw} onChange={setKw} placeholder="شرح، ماژول، مبلغ یا شماره…" />
              </div>
              <div className="stmt-filter">
                <label>واحد پول</label>
                <select className="select" value={currency} onChange={(e) => changeCurrency(e.target.value)}>
                  <option value="">همه ارزها</option>
                  {ccys.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
                </select>
              </div>
              <div className="stmt-filter">
                <label>نوعیت</label>
                <select className="select" value={module} onChange={(e) => setModule(e.target.value)}>
                  <option value="">---انتخاب---</option>
                  {["Journal", "Sent Hawala", "Rec Hawala", "Exchange", "Transaction", "Cheque", "Opening Balance", "Expense"].map((m) => (
                    <option key={m} value={m}>{m === "Journal" ? "روزنامه" : m === "Sent Hawala" ? "حوالهٔ ارسالی" : m === "Rec Hawala" ? "حوالهٔ دریافتی" : m === "Exchange" ? "تبادله" : m === "Transaction" ? "انتقالات" : m === "Cheque" ? "چک" : m === "Opening Balance" ? "بیلانس افتتاحیه" : "مصارف"}</option>
                  ))}
                </select>
              </div>
              <div className="stmt-filter">
                <label>جمع / بنام</label>
                <select className="select" value={direction} onChange={(e) => setDirection(e.target.value)}>
                  <option value="">همه</option>
                  <option value="debit">بنام</option>
                  <option value="credit">جمع</option>
                </select>
              </div>
              <div className="stmt-filter">
                <label>از تاریخ</label>
                <DatePicker className="input ltr" value={from} onChange={(e) => setFrom(e.target.value)} />
              </div>
              <div className="stmt-filter">
                <label>الی تاریخ</label>
                <DatePicker className="input ltr" value={to} onChange={(e) => setTo(e.target.value)} />
              </div>
              <ColumnMenu labels={colLabels} hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset} widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} />
              <button className="btn btn-sm btn-primary" onClick={() => reloadRows()}><Search size={13} /> جستجو</button>
              <button className="btn btn-sm" onClick={() => { setCurrency(""); setModule(""); setFrom(""); setTo(""); setKw(""); setDirection(""); }}>پاک کردن</button>
              <button className="btn btn-sm" onClick={() => setOpenOB(true)}><Wallet size={14} /> ماندهٔ افتتاحیه</button>
              <button className="btn btn-sm" onClick={() => exportStatement("csv")}><Download size={14} /> CSV</button>
              <button className="btn btn-sm" onClick={() => exportStatement("xls")}><Download size={14} /> Excel</button>
              <button className="btn btn-sm" onClick={() => window.print()}><Printer size={14} /> چاپ</button>
            </div>
            )}

            <div className="stmt-party">
              <div className="stmt-party-main">
                <b>{name}</b>
                <span>آدرس: {customer.address || "—"}</span>
                <span>موبایل: <i dir="ltr">{customer.phone || "—"}</i></span>
                <span>ایمیل: <i dir="ltr">{customer.email || "—"}</i></span>
              </div>
              <div className="stmt-party-side">
                <span>تاریخ: <b>{todayJalali()}</b></span>
                <span>واحد پول: <b>{primary?.name || currentCcyName || "همهٔ ارزها"}</b></span>
                <span>حساب: <b dir="ltr">{customer.account ?? "—"}</b></span>
              </div>
            </div>

            <div className="stmt-letterhead">
              <LetterheadBlock title="استیتمنت حساب" subtitle={`${name} — ${primary?.name || currentCcyName || "همهٔ ارزها"}`} />
            </div>

            <div className="stmt-ccy-tabs" role="tablist" aria-label="استیتمنت بر اساس ارز">
              {ccyTabs.map((b) => (
                <button key={b.uid} role="tab" aria-selected={currency === b.uid}
                  className={currency === b.uid ? "active" : ""} onClick={() => changeCurrency(b.uid)}>
                  <b>{b.name}</b>
                  <span dir="ltr">{fmt(Math.abs(b.net))}</span>
                </button>
              ))}
            </div>

            <div className="stmt-summary">
              <div><span>توتل جمع</span><b>{fmt(Math.abs(totals.c))}</b></div>
              <div><span>مانده حسابی</span><b className={balanceNow < 0 ? "neg" : ""}>{fmt(Math.abs(balanceNow))}{balanceNow < 0 ? "-" : ""}</b></div>
              <div><span>توتل بنام</span><b>{fmt(Math.abs(totals.d))}</b></div>
            </div>

            <ColumnHider key={loadingRows ? "load" : "ready"} scopeRef={tableScope} hidden={cols.hidden} widths={cols.widths} />
            {loadingRows ? <Loading /> : (
              <div className="table-wrap" ref={tableScope}>
                {displayRows.length ? (
                  <table className="tbl stmt-tbl">
                    <thead>
                      <tr>
                        <th>#</th>
                        <SortTh label="تاریخ" col="statement_date" sort={sortedRows.sort} onSort={sortedRows.toggle} />
                        <SortTh label="تفصیلات" col="description" sort={sortedRows.sort} onSort={sortedRows.toggle} />
                        <SortTh label="جمع" col="credit" sort={sortedRows.sort} onSort={sortedRows.toggle} />
                        <SortTh label="بنام" col="debit" sort={sortedRows.sort} onSort={sortedRows.toggle} />
                        <SortTh label="مانده حساب" col="running" sort={sortedRows.sort} onSort={sortedRows.toggle} />
                        <th>ملاحظہ شد</th><th>رنگ</th><th>عملیات</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleRows.map((r, i) => {
                        const rowIndex = firstVisibleIndex + i;
                        const time = r.sorting_date_time ? formatCalendarTime(r.sorting_date_time) : "";
                        const newDay = rowIndex === 0 || String(r.statement_date) !== String(sortedRows.rows[rowIndex - 1]?.statement_date);
                        const rowClass = newDay ? "stmt-new-day" : "";
                        return (
                          <tr key={r.uid + r.id}
                            className={rowClass || undefined}
                            style={r.color_code_statement && r.color_code_statement !== "#ffffff" ? {
                              background: markTint(r.color_code_statement),
                              boxShadow: `inset 3px 0 0 ${r.color_code_statement}`,
                            } : undefined}>
                            <td className="stmt-idx">{rowIndex + 1}</td>
                            <td className="stmt-date">
                              <b><DateText value={r.statement_date} /></b>
                              {time && <i className="time-pill">در {time}</i>}
                            </td>
                            <td className="stmt-desc">
                              <b>{r.module_name || "—"}</b>
                              {(r.description || stmtDetails(r)) && <span>{r.description || stmtDetails(r)}</span>}
                            </td>
                            <td className={`ltr money ${toNum(r.credit) ? "pos" : "zero"}`}>{toNum(r.credit) ? fmt(r.credit) : "0"} <small>{r.ccy?.name || ""}</small></td>
                            <td className={`ltr money ${toNum(r.debit) ? "neg" : "zero"}`}>{toNum(r.debit) ? `${fmt(r.debit)}-` : "0"} <small>{r.ccy?.name || ""}</small></td>
                            <td className={`ltr money ${r.running < 0 ? "neg" : r.running > 0 ? "pos" : "zero"}`}>{fmt(Math.abs(r.running))}{r.running < 0 ? "-" : ""} <small>{r.ccy?.name || ""}</small></td>
                            <td className="stmt-check">{r.isPrior ? "—" : <input type="checkbox" aria-label="ملاحظه شد" checked={r.check_status === "yes"} onChange={(e) => setChecked(r, e.target.checked)} />}</td>
                            <td>
                              {r.isPrior ? "—" : <select className="stmt-color-select" aria-label="رنگ علامت"
                                value={r.color_code_statement || "#ffffff"} onChange={(e) => setMark(r, e.target.value)}
                                style={{ borderColor: markColor(r.color_code_statement).value }}>
                                {MARK_COLORS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                              </select>}
                            </td>
                            <td>
                              {r.isPrior ? "—" : (
                                <div className="tbl-act">
                                  {statementEditTarget(r) && (
                                    <button className="act" type="button" title="ویرایش این معامله"
                                      onClick={() => setEditTarget(statementEditTarget(r))}><Pencil size={12} /></button>
                                  )}
                                  <button className="act danger" title="حذف سند" aria-label="حذف سند" type="button" onClick={() => deleteRow(r)}><Trash2 size={12} /></button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td colSpan={3} className="stmt-foot-label">جمله</td>
                        <td className="ltr pos">{fmt(totals.c)}</td>
                        <td className="ltr neg">{fmt(totals.d)}</td>
                        {/* همان قرارداد ستون «مانده»: c−d؛ منفی = مشتری بدهکار، با همان رنگ و علامت */}
                        <td className={`ltr money ${totals.c - totals.d < 0 ? "neg" : totals.c - totals.d > 0 ? "pos" : "zero"}`}>{fmt(Math.abs(totals.c - totals.d))}{totals.c - totals.d < 0 ? "-" : ""}</td>
                        <td colSpan={3} />
                      </tr>
                      <tr>
                        <td colSpan={3} className="stmt-foot-label">معاملات تا اجرا</td>
                        <td /><td /><td className="ltr zero">0</td><td colSpan={3} />
                      </tr>
                      <tr>
                        <td colSpan={3} className="stmt-foot-label">چک های تا اجرا</td>
                        <td /><td /><td className="ltr zero">0</td><td colSpan={3} />
                      </tr>
                    </tfoot>
                  </table>
                ) : <Empty title="گردش حسابی وجود ندارد" desc="برای این فلتر قیدی پیدا نشد" />}
              </div>
            )}
            {displayRows.length > 0 && (
              <Pagination page={current} pages={pages} total={displayRows.length} onPage={setPage}
                label="قید استیتمنت" pageSize={pageSize}
                onPageSize={(n) => { setPageSize(n); setPage(1); }} />
            )}
            <div className="stmt-letterhead-footer"><LetterheadFooter /></div>
            </div>

            {printAll && (
              <div className="stmt-print">
                <section className="stmt-print-customer">
                  <div className="stmt-print-who">
                    <span className="stmt-print-label">مشتری</span>
                    <h2>{name}</h2>
                    <div className="stmt-print-meta">
                      <span>حساب <b dir="ltr">{customer.account ?? "—"}</b></span>
                      <span>واحد پول <b>{primary?.name || currentCcyName || "همهٔ ارزها"}</b></span>
                      {hasPhone && <span>تلیفون <b dir="ltr">{printPhone}</b></span>}
                      {printPeriod && <span>دوره {printPeriod}</span>}
                      {hasAddress && <span className="stmt-print-address">آدرس <b>{printAddress}</b></span>}
                    </div>
                  </div>
                  <div className="stmt-print-balance">
                    <span>مانده حساب</span>
                    <b dir="ltr">{fmt(Math.abs(balanceNow))}{balanceNow < 0 ? "-" : ""}</b>
                    <small>{primary?.name || currentCcyName || "همهٔ ارزها"}</small>
                  </div>
                </section>


                <table className="stmt-print-tbl">
                  <thead>
                    <tr>
                      <th className="num">#</th>
                      <th>تاریخ</th>
                      <th>تفصیلات</th>
                      <th className="num">جمع</th>
                      <th className="num">بنام</th>
                      <th className="num">مانده</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRows.rows.map((r, i) => (
                      <tr key={`p-${r.uid}-${r.id}`}>
                        <td className="num">{i + 1}</td>
                        <td className="stmt-print-date"><DateText value={r.statement_date} /></td>
                        <td>
                          <b>{r.description || stmtDetails(r) || r.module_name || "—"}</b>
                          {(r.description || stmtDetails(r)) && r.module_name ? <small>{r.module_name}</small> : null}
                        </td>
                        <td className="num">{toNum(r.credit) ? fmt(Math.abs(toNum(r.credit))) : "—"}</td>
                        <td className="num">{toNum(r.debit) ? `${fmt(Math.abs(toNum(r.debit)))}-` : "—"}</td>
                        <td className="num">{fmt(Math.abs(r.running))}{r.running < 0 ? "-" : ""}</td>
                      </tr>
                    ))}
                    {!sortedRows.rows.length && (
                      <tr><td colSpan={6} className="stmt-print-empty">گردش حسابی برای این فیلتر وجود ندارد</td></tr>
                    )}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={3}>جمع کل</td>
                      <td className="num">{fmt(totals.c)}</td>
                      <td className="num">{fmt(totals.d)}</td>
                      <td className="num">{fmt(Math.abs(balanceNow))}{balanceNow < 0 ? "-" : ""}</td>
                    </tr>
                  </tfoot>
                </table>
                {getLetterhead().footer && <div className="stmt-print-footer">{getLetterhead().footer}</div>}
              </div>
            )}
          </>
        )}

        {tab === "info" && (
          <div className="card-body">
            <div className="grid grid-2">
              <div>
                <div className="section-title">معلومات تماس</div>
                <div className="kv">
                  <dt>نام</dt><dd>{name}</dd>
                  <dt>شماره حساب</dt><dd dir="ltr">{customer.account ?? "—"}</dd>
                  <dt>تلیفون</dt><dd dir="ltr">{customer.phone || "—"}</dd>
                  <dt>واتس‌اپ</dt><dd dir="ltr">{customer.whatsapp || "—"}</dd>
                  <dt>ایمیل</dt><dd dir="ltr">{customer.email || "—"}</dd>
                  <dt>آدرس</dt><dd>{customer.address || "—"}</dd>
                  <dt>تاریخ ثبت</dt><dd><DateText value={customer.created_at} long /></dd>
                </div>
              </div>
              <div>
                <div className="section-title">اطلاعات هویتی / KYC</div>
                <div className="kv">
                  <dt>نوعیت</dt><dd>{type}</dd>
                  <dt>حقیقی/حقوقی</dt><dd>{customer.type_h_k === "k" ? "حقوقی" : "حقیقی"}</dd>
                  <dt>نمبر تذکره</dt><dd dir="ltr">{customer.tazkira || "—"}</dd>
                  <dt>نام پدر</dt><dd>{customer.father_name || "—"}</dd>
                  <dt>وظیفه</dt><dd>{customer.job || "—"}</dd>
                  <dt>منبع عاید</dt><dd>{customer.source_of_income || "—"}</dd>
                  <dt>عاید ماهانه</dt><dd dir="ltr">{customer.monthly_income || "—"}</dd>
                  <dt>درجهٔ خطر</dt><dd>{customer.danger_grade || "—"}</dd>
                  <dt>هدف حساب</dt><dd>{customer.goal_of_account || "—"}</dd>
                </div>
              </div>
            </div>
            {customer.notes ? (
              <>
                <div className="section-title" style={{ marginTop: 14 }}>تفصیل / یادداشت</div>
                <div className="kv">
                  <dd style={{ whiteSpace: "pre-wrap", lineHeight: 2 }}>{customer.notes}</dd>
                </div>
              </>
            ) : null}
          </div>
        )}

        {tab === "balances" && (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>ارز</th><th className="ltr">بنام (debit)</th><th className="ltr">جمع (credit)</th><th className="ltr">مانده</th><th>وضعیت</th><th className="ltr">معادل دالر</th></tr></thead>
              <tbody>
                {(balances || []).map((b) => (
                  <tr key={b.uid}>
                    <td><b>{b.name}</b> <span style={{ color: "var(--muted-2)", fontSize: 10 }}>{b.symbol}</span></td>
                    <td className="ltr">{fmt(b.debit)}</td>
                    <td className="ltr">{fmt(b.credit)}</td>
                    <td className="ltr money" style={{ color: b.net > 0 ? "var(--red)" : b.net < 0 ? "var(--green)" : "var(--muted)" }}>{fmt(Math.abs(b.net))}</td>
                    <td>{b.net > 0 ? <span className="chip amber">بنام</span> : b.net < 0 ? <span className="chip green">جمع</span> : <span className="chip gray">صفر</span>}</td>
                    <td className="ltr">${fmt(Math.abs(b.usd))}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={5}>جمع خالص (معادل دالر)</td><td className="ltr" style={{ color: netUSD >= 0 ? "var(--red)" : "var(--green)" }}>{netUSD >= 0 ? "+" : "−"}${fmt(Math.abs(netUSD))}</td></tr></tfoot>
            </table>
            {!balances?.length && <Empty title="مانده‌ای وجود ندارد" />}
          </div>
        )}
      </div>

      <OpeningModal open={openOB} onClose={() => setOpenOB(false)} customerUid={customer.uid}
        onSaved={() => { reloadRows(); refresh(); }} />
      <EditCustomerModal open={openEdit} onClose={() => setOpenEdit(false)} customer={customer}
        onSaved={() => { reload(); refresh(); }} />
      <StatementEditModal target={editTarget} onClose={() => setEditTarget(null)} />
    </>
  );
}

function OpeningModal({ open, onClose, customerUid, onSaved }: {
  open: boolean; onClose: () => void; customerUid: string; onSaved: () => void;
}) {
  const toast = useToast();
  const [ccys, setCcys] = useState<any[]>([]);
  const [vals, setVals] = useState<Record<string, { d: string; c: string }>>({});
  const [existing, setExisting] = useState<Record<string, boolean>>({});
  const [date, setDate] = useState(todaySql());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    (async () => {
      const cs = await currencies();
      setCcys(cs);
      const existing = await all<any>(`SELECT * FROM customer_opening_balance WHERE customer_id=?`, [customerUid]);
      const posted = await all<any>(`SELECT currency, statement_date, debit, credit FROM statement
        WHERE customer=? AND module_name='Opening Balance' AND COALESCE(hide,'no')<>'yes'
        ORDER BY statement_date DESC, id DESC`, [customerUid]);
      const v: Record<string, { d: string; c: string }> = {};
      const ex: Record<string, boolean> = {};
      for (const c of cs) {
        const e = existing.find((x) => x.currency === c.uid);
        const p = posted.find((x) => x.currency === c.uid);
        // اگر جدول رسمی صفر/خالی بود ولی قید استیتمنت مبلغ داشت، همان را نشان
        // بده تا ذخیرهٔ بعدی، ماندهٔ واقعی را با صفر جایگزین نکند.
        const d = e?.debit && e.debit !== "0" ? e.debit : p?.debit && p.debit !== "0" ? p.debit : "";
        const cr = e?.credit && e.credit !== "0" ? e.credit : p?.credit && p.credit !== "0" ? p.credit : "";
        v[c.uid] = { d: String(d || ""), c: String(cr || "") };
        ex[c.uid] = !!e || !!p;
      }
      setVals(v);
      setExisting(ex);
      setDate(String(posted[0]?.statement_date || "").slice(0, 10) || todaySql());
    })();
  }, [open, customerUid]);

  async function save() {
    setBusy(true);
    try {
      for (const c of ccys) {
        const v = vals[c.uid];
        if (!v) continue;
        const d = num(v.d), cr = num(v.c);
        if (d || cr || existing[c.uid]) await setOpeningBalance(customerUid, c.uid, d, cr, date);
      }
      toast.push("ماندهٔ افتتاحیه ذخیره شد");
      onSaved(); onClose();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={onClose} title="ماندهٔ افتتاحیه مشتری" size="lg"
      sub="بنام = مشتری مقروض / جمع = صرافی مقروض"
      footer={<><button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? <span className="spinner light" /> : <Wallet size={15} />} ذخیره</button><button className="btn" onClick={onClose}>انصراف</button></>}>
      <div className="stmt-ob-date">
        <Field label="تاریخ ثبت در استیتمنت"><DatePicker className="input ltr" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <span>همهٔ ردیف‌های افتتاحیهٔ این مشتری با همین تاریخ در استیتمنت ثبت می‌شوند.</span>
      </div>
      <div className="grid grid-2" style={{ gap: 10 }}>
        {ccys.map((c) => (
          <div key={c.uid} style={{ border: "1px solid var(--line)", borderRadius: 11, padding: 10, background: "var(--card)" }}>
            <div style={{ fontWeight: 700, fontSize: 11.5, marginBottom: 6 }}>{c.name} <span style={{ color: "var(--muted-2)", fontSize: 9.5 }}>{c.symbol}</span></div>
            <div className="field-row">
              <Field label="بنام (debit)"><input className="input ltr" value={vals[c.uid]?.d || ""} onChange={(e) => setVals((v) => ({ ...v, [c.uid]: { ...v[c.uid], d: e.target.value } }))} placeholder="0" /></Field>
              <Field label="جمع (credit)"><input className="input ltr" value={vals[c.uid]?.c || ""} onChange={(e) => setVals((v) => ({ ...v, [c.uid]: { ...v[c.uid], c: e.target.value } }))} placeholder="0" /></Field>
            </div>
          </div>
        ))}
      </div>
      <div className="notice warn" style={{ marginTop: 12 }}><div>ماندهٔ افتتاحیهٔ قبلی این مشتری جایگزین می‌شود و قید قبلی آن در استیتمنت حذف می‌گردد.</div></div>
    </Modal>
  );
}

function EditCustomerModal({ open, onClose, customer, onSaved }: {
  open: boolean; onClose: () => void; customer: any; onSaved: () => void;
}) {
  const toast = useToast();
  const [f, setF] = useState<any>(customer || {});
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setF({ ...customer }); }, [open, customer]);
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));

  async function save() {
    const account = String(f.account ?? "").trim();
    if (account && (await customerAccountExists(account, customer.uid))) {
      toast.push(t("نمبر حساب {{0}} قبلاً برای مشتری دیگری ثبت شده است", [account]), "error");
      return;
    }
    setBusy(true);
    try {
      await updateRow("customers", customer.id, {
        firstname: f.firstname, lastname: f.lastname, phone: f.phone, whatsapp: f.whatsapp,
        email: f.email, address: f.address, account: num(account) || null,
        type: f.type, type_h_k: f.type_h_k, tazkira: f.tazkira, father_name: f.father_name,
        job: f.job, source_of_income: f.source_of_income, monthly_income: f.monthly_income,
        goal_of_account: f.goal_of_account, danger_grade: f.danger_grade,
        // با تغییر نوعیت، پرچم is_customer فقط برای نمایندگی/خروج از آن هماهنگ
        // می‌شود؛ تغییر نوعیت نباید قیدها یا اطلاعات دیگر را دست بزند.
        is_customer: isRepCustomerType(f.type) ? "yes"
          : (isRepCustomerType(customer.type) ? "no" : customer.is_customer),
        is_temporary: f.is_temporary, statement_access: f.statement_access,
      });
      toast.push("معلومات مشتری به‌روز شد");
      onSaved(); onClose();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={onClose} title="ویرایش معلومات مشتری" size="lg"
      footer={<><button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? <span className="spinner light" /> : <Pencil size={14} />} ذخیره</button><button className="btn" onClick={onClose}>انصراف</button></>}>
      <div className="grid grid-2" style={{ marginBottom: 12 }}>
        <Field label="نام"><input className="input" value={f.firstname || ""} onChange={(e) => set("firstname", e.target.value)} /></Field>
        <Field label="تخلص / شرکت"><input className="input" value={f.lastname || ""} onChange={(e) => set("lastname", e.target.value)} /></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="شماره حساب"><input className="input ltr" value={f.account || ""} onChange={(e) => set("account", e.target.value)} /></Field>
        <Field label="تلیفون"><input className="input ltr" value={f.phone || ""} onChange={(e) => set("phone", e.target.value)} /></Field>
        <Field label="واتس‌اپ"><input className="input ltr" value={f.whatsapp || ""} onChange={(e) => set("whatsapp", e.target.value)} /></Field>
      </div>
      <Field label="آدرس" style={{ marginBottom: 12 }}><input className="input" value={f.address || ""} onChange={(e) => set("address", e.target.value)} /></Field>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="نوعیت"><select className="select" value={f.type || "general"} onChange={(e) => set("type", e.target.value)}>
          {customerTypeOptions(f.type || "general").map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select></Field>
        <Field label="تذکره"><input className="input ltr" value={f.tazkira || ""} onChange={(e) => set("tazkira", e.target.value)} /></Field>
        <Field label="نام پدر"><input className="input" value={f.father_name || ""} onChange={(e) => set("father_name", e.target.value)} /></Field>
      </div>
      <div className="grid grid-3">
        <Field label="منبع عاید"><input className="input" value={f.source_of_income || ""} onChange={(e) => set("source_of_income", e.target.value)} /></Field>
        <Field label="درجهٔ خطر"><select className="select" value={f.danger_grade || "low"} onChange={(e) => set("danger_grade", e.target.value)}>
          <option value="low">کم</option><option value="medium">متوسط</option><option value="high">بلند</option>
        </select></Field>
      </div>
    </Modal>
  );
}

/** تفصیل ردیف استیتمنت وقتی توضیح ثبت‌شده ندارد: شماره حواله و طرفین آن. */
function stmtDetails(r: any): string {
  const num = r.hawala ? `#${r.hawala}` : "";
  const parties = [r.sender, r.receiver].map((x) => String(x || "").trim()).filter(Boolean).join(" → ");
  return [num, parties].filter(Boolean).join(" — ");
}
