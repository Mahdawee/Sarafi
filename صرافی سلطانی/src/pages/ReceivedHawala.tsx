import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ArrowDownToLine, CheckCircle2, Download, Eye, Landmark, Pencil, Plus, Printer, Send, Trash2, Upload, X, XCircle, Undo2 } from "lucide-react";
import { useApp, loadCustomersForPicker } from "../state/app";
import { useAsync, useDebounced, useTablePageSize } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { hawalaList, isRecHawalaCash } from "../db/queries";
import { all } from "../db/database";
import { cancelReceivedHawala, createReceivedHawala, deleteByUid, nextHawalaNumber, nextNumber, passReceivedHawala, passReceivedHawalaBatch, round2, undoReceivedHawalaPass } from "../db/accounting";
import {
  Confirm, CurrencySelect, CustomerPicker, DateText, Empty, ErrorBox, Field, Loading, Modal, PageHead,
  Pagination, SearchInput, SearchSelect, useToast,
  DatePicker,
} from "../components/ui";
import { ColumnHider, ColumnMenu, SortTh, useColumnVisibility, useTableSort } from "../components/DataTools";
import { HawalaEditModal } from "../components/HawalaEdit";
import { CustomerBalanceLine } from "../components/BalanceHint";
import { fmt, num } from "../lib/format";
import { preferredCurrency } from "../lib/prefs";
import { hawalaRepCustomers } from "../lib/hawala";
import { exportCsv, exportExcel } from "../lib/csv";
import { todaySql } from "../db/util";
import { printPage } from "../lib/print";

/** فقط حوالهٔ در انتظار و لغو‌نشده قابل انتخاب/اجرای گروهی است. */
function isPendingRec(h: any): boolean {
  return h?.status === "pending" && h?.cancelled !== "yes";
}

export default function ReceivedHawala() {
  const { currencies, revision, refresh, company } = useApp();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = usePageMemory("rec-hawala.q", "");
  const dq = useDebounced(q);
  const [status, setStatus] = usePageMemory("rec-hawala.status", params.get("status") || "", { reset: params.has("status") });
  const [from, setFrom] = usePageMemory("rec-hawala.from", "");
  const [to, setTo] = usePageMemory("rec-hawala.to", "");
  const [currency, setCurrency] = usePageMemory("rec-hawala.currency", "");
  const [account, setAccount] = usePageMemory("rec-hawala.account", "");
  const [page, setPage] = usePageMemory("rec-hawala.page", 1);
  const [pageSize, setPageSize] = useTablePageSize();
  const [open, setOpen] = useState(params.get("new") === "1");
  const [selected, setSelected] = useState<any>(null);
  const [deleting, setDeleting] = useState<any>(null);
  const [passing, setPassing] = useState<any>(null);
  const [cancelling, setCancelling] = useState<any>(null);
  const [undoing, setUndoing] = useState<any>(null);
  const [editing, setEditing] = useState<any>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [batchAccount, setBatchAccount] = useState("");
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchConfirm, setBatchConfirm] = useState<null | { to: string }>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const [customers, setCustomers] = useState<any[]>([]);
  const tableScope = useRef<HTMLDivElement>(null);
  const colLabels = ["#", "تاریخ", "تاریخ پاس", "نمبر حواله", "فرستنده", "گیرنده", "از کانال", "به کانال", "ولایت", "مبلغ", "نرخ", "مبلغ تبادله", "تذکره", "موبایل", "سند", "وضعیت", "کمیشن کانال", "کمیشن شعبه", "کمیشن پاس", "ثبت‌کننده", "عملیات"];
  const cols = useColumnVisibility("rec-hawala");
  // ستون‌های پنهان نباید colspanهای جمع پایین جدول را به‌هم بریزند
  const footSpan = (from: number, to: number, content: any = "", cls?: string, style?: any) => {
    const n = Array.from({ length: to - from + 1 }, (_, k) => from + k).filter((i) => !cols.hidden.includes(i)).length;
    return n ? <td colSpan={n} className={cls} style={style}>{content}</td> : null;
  };
  const footCell = (i: number, content: any, cls?: string, style?: any) =>
    cols.hidden.includes(i) ? null : <td className={cls} style={style}>{content}</td>;

  useEffect(() => { loadCustomersForPicker().then(setCustomers); }, [revision]);
  const accountOptions = useMemo(() => (customers || []).map((c: any) => ({
    value: c.uid,
    label: c.name_full || `${c.firstname || ""} ${c.lastname || ""}`.trim(),
    sub: c.account ? `#${c.account}` : "",
  })), [customers]);
  const tableSort = useTableSort();
  const { data, loading, error, reload } = useAsync(
    () => hawalaList("rec", {
      q: dq, status, from, to, currency, account, page, pageSize,
      sortKey: tableSort.sort.key, sortDir: tableSort.sort.dir,
    }),
    [dq, status, from, to, currency, account, page, pageSize, revision, tableSort.sort.key, tableSort.sort.dir]
  );
  const pendingRows = useMemo(() => (data?.rows || []).filter(isPendingRec), [data]);
  const pickedRows = useMemo(() => (data?.rows || []).filter((h: any) => picked.has(h.uid)), [data, picked]);
  const pickedPending = useMemo(() => pickedRows.filter(isPendingRec), [pickedRows]);
  const allPendingPicked = pendingRows.length > 0 && pendingRows.every((h: any) => picked.has(h.uid));
  const somePendingPicked = pendingRows.some((h: any) => picked.has(h.uid));
  const batchTargets = useMemo(
    () => (customers || []).filter((c: any) => c.uid !== company?.uid),
    [customers, company?.uid]
  );
  const batchTargetName = useMemo(() => {
    const c = (customers || []).find((x: any) => x.uid === batchAccount);
    return c?.name_full || `${c?.firstname || ""} ${c?.lastname || ""}`.trim() || batchAccount;
  }, [customers, batchAccount]);
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = somePendingPicked && !allPendingPicked;
  }, [somePendingPicked, allPendingPicked]);
  useEffect(() => {
    // با تغییر فلتر/صفحه، انتخاب‌های قبلی به ردیف‌های صفحهٔ تازه قاطی نشوند.
    setPicked(new Set());
  }, [q, status, from, to, currency, account, page, pageSize, revision]);
  useEffect(() => {
    const editUid = params.get("edit");
    if (!editUid) return;
    all<any>(`SELECT * FROM recieved_hawala WHERE uid=?`, [editUid]).then((rs) => {
      if (rs[0]) {
        setEditing(rs[0]);
        params.delete("edit");
        setParams(params, { replace: true });
      }
    });
  }, [params]);

  useEffect(() => {
    if (params.get("new") === "1") { setOpen(true); params.delete("new"); setParams(params, { replace: true }); }
  }, []);
  useEffect(() => {
    // فقط وقتی پارامتر وضعیت در آدرس آمده باشد مقدار حافظه را بازنویسی می‌کنیم؛
    // وگرنه برگشت به همین صفحه فیلتر و شمارهٔ صفحهٔ قبلی را از دست می‌داد.
    if (!params.has("status")) return;
    setStatus(params.get("status") || "");
    setPage(1);
  }, [params]);

  async function remove() {
    if (!deleting) return;
    try { await deleteByUid("Rec Hawala", deleting.uid); toast.push("حواله حذف شد"); setDeleting(null); reload(); refresh(); }
    catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }
  async function exportRows(format: "csv" | "xls") {
    try {
      const res = await hawalaList("rec", {
        q: dq, status, from, to, currency, account, page: 1, pageSize: 100000,
        sortKey: tableSort.sort.key, sortDir: tableSort.sort.dir,
      });
      const columns = [
        { key: "rec_hawala_date", title: "تاریخ" },
        { key: "rec_hawala_num", title: "نمبر حواله" },
        { key: "sender_name", title: "فرستنده" },
        { key: "reciever_name", title: "گیرنده" },
        { key: "province", title: "ولایت" },
        { key: "from_account_name", title: "از کانال" },
        { key: "to_account_name", title: "به حساب" },
        { key: "rec_amount", title: "مبلغ" },
        { key: "rec_currency_name", title: "ارز" },
        { key: "rate", title: "نرخ" },
        { key: "send_amount", title: "مبلغ تبادله" },
        { key: "credit_commission", title: "کمیشن کانال" },
        { key: "debit_commission", title: "کمیشن شعبه" },
        { key: "pass_commission", title: "کمیشن پاس" },
        { key: "status", title: "وضعیت" },
        { key: "description", title: "تفصیل" },
      ];
      const name = `received-hawala-${new Date().toISOString().slice(0, 10)}`;
      await (format === "csv" ? exportCsv : exportExcel)(name, columns, res.rows, "حواله‌های دریافتی");
      toast.push(`خروجی ${format === "csv" ? "CSV" : "Excel"} ذخیره شد`);
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  async function cancel() {
    if (!cancelling) return;
    try {
      await cancelReceivedHawala(cancelling.uid);
      toast.push("حواله لغو شد و سطر «حواله کنسلی» در استیتمنت ثبت گردید");
      setCancelling(null); setSelected(null); reload(); refresh();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  async function undoPass() {
    if (!undoing) return;
    try {
      await undoReceivedHawalaPass(undoing.uid);
      toast.push("اجرای حواله برگردانده شد و حواله دوباره در انتظار قرار گرفت");
      setUndoing(null); setSelected(null); reload(); refresh();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  function toggleRow(h: any) {
    if (!isPendingRec(h)) return;
    togglePick(h.uid, !picked.has(h.uid));
  }
  function onRowKey(event: React.KeyboardEvent<HTMLTableRowElement>, h: any) {
    if (event.key !== " " && event.key !== "Enter") return;
    const target = event.target as HTMLElement;
    if (target.closest("button, input, select, textarea, a, label")) return;
    event.preventDefault();
    toggleRow(h);
  }
  function togglePick(uid: string, checked: boolean) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (checked) next.add(uid); else next.delete(uid);
      return next;
    });
  }
  function toggleAllPending(checked: boolean) {
    setPicked((prev) => {
      const next = new Set(prev);
      pendingRows.forEach((h: any) => { if (checked) next.add(h.uid); else next.delete(h.uid); });
      return next;
    });
  }

  async function runBatchPass(toAccount: string) {
    if (batchBusy) return;
    const rows = pickedPending;
    if (!rows.length) { toast.push("حوالهٔ در انتظاری انتخاب نشده است", "error"); setBatchConfirm(null); return; }
    if (!toAccount && !company?.uid) { toast.push("حساب شرکت پیدا نشد", "error"); setBatchConfirm(null); return; }
    setBatchBusy(true);
    try {
      const n = await passReceivedHawalaBatch(rows.map((h: any) => h.uid), toAccount || company.uid, todaySql(), {
        // نقد = قید مخفی شرکت؛ حساب = جمع شدن مبلغ در حساب مشتری انتخاب‌شده.
        hawalaStatusType: toAccount ? "hawala_status_account" : "hawala_status_cash",
      });
      setPicked(new Set());
      setBatchAccount("");
      toast.push(`${n} حواله ${toAccount ? "به حساب پاس" : "به صورت نقد اجرا"} شد`);
      reload();
      refresh();
    } catch (e: any) {
      // تابع گروهی همهٔ ردیف‌ها را اول اعتبارسنجی می‌کند؛ در خطا هیچ چیز ثبت نشده
      // و انتخاب‌ها برای اصلاح/تلاش دوباره باقی می‌مانند.
      toast.push(String(e?.message || e), "error");
    } finally {
      setBatchBusy(false);
      setBatchConfirm(null);
    }
  }

  return (
    <>
      <PageHead title="لیست حواله های دریافتی" desc="حواله‌های وارده از نمایندگی‌ها و اجرای آن‌ها"
        actions={<>
          <button className="btn" onClick={() => printPage()}><Printer size={15} /> چاپ</button>
          <button className="btn" onClick={() => exportRows("csv")}><Download size={15} /> CSV</button>
          <button className="btn" onClick={() => exportRows("xls")}><Download size={15} /> Excel</button>
          <button className="btn btn-primary" onClick={() => setOpen(true)}><Plus size={16} /> حوالهٔ جدید</button>
        </>} />

      <div className="card">
        <div className="toolbar">
          <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="جستجوی نمبر، فرستنده، گیرنده…" style={{ flex: 1, minWidth: 200 }} />
          <div style={{ width: 140 }}><SearchSelect value={status} onChange={(v) => { setStatus(v); setPage(1); }} allowEmpty emptyLabel="همه وضعیت‌ها"
            options={[{ value: "pending", label: "در انتظار" }, { value: "passed", label: "پاس‌شده" }, { value: "cancelled", label: "لغوشده" }]} /></div>
          <DatePicker className="input" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} style={{ width: 135 }} />
          <DatePicker className="input" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} style={{ width: 135 }} title="تا تاریخ" />
          <div style={{ width: 150 }}><CurrencySelect value={currency} onChange={(v) => { setCurrency(v); setPage(1); }} currencies={currencies} includeAll /></div>
          <div style={{ width: 190 }}><SearchSelect value={account} onChange={(v) => { setAccount(v); setPage(1); }} allowEmpty emptyLabel="همه حساب‌ها"
            options={accountOptions} /></div>
          <ColumnMenu labels={colLabels} hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset} widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} />
          {(q || status || from || to || currency || account) && <button className="btn btn-sm btn-ghost" onClick={() => { setQ(""); setStatus(""); setFrom(""); setTo(""); setCurrency(""); setAccount(""); setPage(1); }}><X size={13} /> پاک کردن</button>}
        </div>
        <div className="bulk-pass-bar">
          <div className={`bulk-selection ${pickedPending.length ? "active" : ""}`} aria-live="polite">
            <span className="bulk-selection-num">{pickedPending.length.toLocaleString("fa-AF")}</span>
            <div className="bulk-selection-copy">
              <b>{pickedPending.length ? "آمادهٔ اجرای گروهی" : "چیزی انتخاب نشده"}</b>
              <small>
                {pendingRows.length
                  ? `از ${pendingRows.length.toLocaleString("fa-AF")} حوالهٔ در انتظار این صفحه`
                  : "در این صفحه حوالهٔ در انتظاری نیست"}
              </small>
            </div>
          </div>
          <div className="bulk-pass-target">
            <CustomerPicker customers={batchTargets} value={batchAccount} onChange={setBatchAccount}
              placeholder="حساب مقصد (اختیاری)" />
          </div>
          <button type="button" className="btn btn-success" disabled={!pickedPending.length || batchBusy}
            onClick={() => setBatchConfirm({ to: "" })}>
            {batchBusy ? <span className="spinner light" /> : <CheckCircle2 size={15} />} پاس/اجرا
          </button>
          <button type="button" className="btn btn-primary" disabled={!pickedPending.length || !batchAccount || batchBusy}
            onClick={() => setBatchConfirm({ to: batchAccount })}>
            {batchBusy ? <span className="spinner light" /> : <Landmark size={15} />} پاس به حساب
          </button>
        </div>
        {error && <ErrorBox error={error} onRetry={reload} />}
        {loading && !data ? <Loading /> : data ? (
          <>
            <ColumnHider scopeRef={tableScope} hidden={cols.hidden} widths={cols.widths} />
            <div className="table-wrap" ref={tableScope}>
              {data.rows.length ? (
                <table className="tbl tbl-hawala" data-span-managed="1">
                  <thead>
                    <tr>
                      <th className="rec-pick-cell">
                        <span className="rec-pick-wrap">
                          <span className="rec-pick-control">
                            <input ref={selectAllRef} type="checkbox" className="rec-pick" checked={allPendingPicked}
                              disabled={!pendingRows.length} onChange={(e) => toggleAllPending(e.target.checked)}
                              aria-label="انتخاب همه حواله‌های در انتظار" title="انتخاب همه حواله‌های در انتظار" />
                            <span className="rec-pick-mark" aria-hidden="true">
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                            </span>
                          </span>
                          <span className="rec-pick-index" title="شمارهٔ ردیف">#</span>
                        </span>
                      </th>
                      <SortTh label="تاریخ" col="rec_hawala_date" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="تاریخ پاس" col="status_date" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="نمبر حواله" col="rec_hawala_num" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="فرستنده" col="sender_name" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="گیرنده" col="reciever_name" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="از کانال" col="from_account_name" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="به کانال" col="to_account_name" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="ولایت" col="province" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="مبلغ" col="rec_amount" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} className="ltr" />
                      <SortTh label="نرخ" col="rate" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} className="ltr" />
                      <SortTh label="مبلغ تبادله" col="send_amount" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} className="ltr" />
                      <th>تذکره</th><th>موبایل</th><th>سند</th>
                      <SortTh label="وضعیت" col="status" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="کمیشن کانال" col="credit_commission" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} className="ltr" />
                      <SortTh label="کمیشن شعبه" col="debit_commission" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} className="ltr" />
                      <SortTh label="کمیشن پاس" col="pass_commission" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} className="ltr" />
                      <SortTh label="ثبت‌کننده" col="user_name" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <th style={{ width: 164 }}>عملیات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((h, i) => (
                      <tr key={h.uid}
                        role="row"
                        tabIndex={isPendingRec(h) ? 0 : undefined}
                        aria-selected={isPendingRec(h) ? picked.has(h.uid) : undefined}
                        onClick={(event) => {
                          const target = event.target as HTMLElement;
                          if (target.closest("button, input, select, textarea, a, label")) return;
                          toggleRow(h);
                        }}
                        onKeyDown={(event) => onRowKey(event, h)}
                        className={`${isPendingRec(h) ? "row-pending row-pickable" : h.cancelled === "yes" || h.status === "cancelled" ? "row-cancelled" : "row-passed"}${picked.has(h.uid) ? " row-selected" : ""}`}>
                        <td className="rec-pick-cell">
                          <span className="rec-pick-wrap">
                            {isPendingRec(h) ? (
                              <span className="rec-pick-control">
                                <input type="checkbox" className="rec-pick" checked={picked.has(h.uid)}
                                  onClick={(event) => event.stopPropagation()}
                                  onChange={(e) => togglePick(h.uid, e.target.checked)}
                                  aria-label={`انتخاب حوالهٔ ${h.rec_hawala_num ?? h.uid}`} />
                                <span className="rec-pick-mark" aria-hidden="true">
                                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                                </span>
                              </span>
                            ) : <span className="rec-pick-gap" aria-hidden="true" />}
                            <span className="rec-pick-index" title="شمارهٔ ردیف">{(page - 1) * pageSize + i + 1}</span>
                          </span>
                        </td>
                        <td><DateText value={h.rec_hawala_date} /></td>
                        <td><DateText value={h.status_date} /></td>
                        <td><span className="chip gray" dir="ltr">{h.rec_hawala_num || h.hawala_num_manual || "—"}</span></td>
                        <td style={{ fontWeight: 700 }}>{h.sender_name || "—"}</td>
                        <td>{h.reciever_name || "—"}</td>
                        <td style={{ fontSize: 10.5 }}>{h.from_account_name || "—"}</td>
                        <td style={{ fontSize: 10.5 }}>{h.to_account_name || h.user_name_channel || "—"}</td>
                        <td>{h.province || "—"}</td>
                        <td className="ltr money">{fmt(h.rec_amount)} <span style={{ fontSize: 9, color: "var(--muted-2)" }}>{h.rec_ccy}</span></td>
                        <td className="ltr">{h.rate ? fmt(h.rate, 4) : "—"}</td>
                        <td className="ltr">{fmt(h.send_amount)} <span style={{ fontSize: 9, color: "var(--muted-2)" }}>{h.send_ccy}</span></td>
                        <td dir="ltr" style={{ fontSize: 10 }}>{h.nic || "—"}</td>
                        <td dir="ltr" style={{ fontSize: 10 }}>{h.mobile || "—"}</td>
                        <td>{h.hawala_doc ? <span className="chip blue">دارد</span> : "—"}</td>
                        <td>
                          {h.cancelled === "yes" || h.status === "cancelled" ? <span className="chip red">لغو</span>
                            : h.status === "pending" ? <span className="chip amber">در انتظار</span>
                              : <span className="chip green">پاس‌شده</span>}
                        </td>
                        <td className="ltr">{fmt(h.credit_commission)}</td>
                        <td className="ltr">{fmt(h.debit_commission)}</td>
                        <td className="ltr">{fmt(h.pass_commission)}</td>
                        <td style={{ fontSize: 10.5, color: "var(--muted)" }}>{h.user_name || "—"}</td>
                        <td>
                          <div className="tbl-act">
                            <button className="act" title="جزئیات" onClick={() => setSelected(h)}><Eye /></button>
                            {h.status === "pending" && h.cancelled !== "yes" && <button className="act" title="پاس به حساب" onClick={() => setPassing(h)}><CheckCircle2 /></button>}
                            {h.cancelled !== "yes" && <button className="act act-view" title="ویرایش" onClick={() => setEditing(h)}><Pencil /></button>}
                            {h.cancelled !== "yes" && h.status === "pending" && <button className="act danger" title="لغو حواله" onClick={() => setCancelling(h)}><XCircle /></button>}
                            {h.cancelled !== "yes" && (h.status === "passed" || h.status === "done") && <button className="act act-view" title="برگرداندن به انتظار" onClick={() => setUndoing(h)}><Undo2 /></button>}
                            <button className="act danger" title="حذف" onClick={() => setDeleting(h)}><Trash2 /></button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      {footSpan(0, 8, "جمله", undefined, { fontWeight: 900 })}
                      {footCell(9, fmt(data.rows.reduce((a: number, r: any) => a + num(r.rec_amount), 0)), "ltr", { fontWeight: 900 })}
                      {footSpan(10, 10)}
                      {footCell(11, fmt(data.rows.reduce((a: number, r: any) => a + num(r.send_amount), 0)), "ltr", { fontWeight: 900 })}
                      {footSpan(12, 15)}
                      {footCell(16, fmt(data.rows.reduce((a: number, r: any) => a + num(r.credit_commission), 0)), "ltr", { fontWeight: 900 })}
                      {footCell(17, fmt(data.rows.reduce((a: number, r: any) => a + num(r.debit_commission), 0)), "ltr", { fontWeight: 900 })}
                      {footCell(18, fmt(data.rows.reduce((a: number, r: any) => a + num(r.pass_commission), 0)), "ltr", { fontWeight: 900 })}
                      {footSpan(19, 20)}
                    </tr>
                  </tfoot>
                </table>
              ) : <Empty title="حواله‌ای پیدا نشد" desc="با دکمهٔ حوالهٔ جدید شروع کنید" />}
            </div>
            <Pagination page={page} pages={data.pages} total={data.total} onPage={setPage} label="حواله" pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(1); }} />
          </>
        ) : null}
      </div>

      <RecModal open={open} onClose={() => setOpen(false)} currencies={currencies} customers={customers}
        company={company} onSaved={() => { reload(); refresh(); }} />

      <Modal open={!!selected} onClose={() => setSelected(null)} title="جزئیات حوالهٔ دریافتی" sub={selected?.uid}
        footer={selected && (
          <>
            {selected.status === "pending" && <button className="btn btn-primary" onClick={() => { setPassing(selected); setSelected(null); }}><CheckCircle2 size={14} /> پاس به حساب</button>}
            {selected.cancelled !== "yes" && <button className="btn" onClick={() => { setEditing(selected); setSelected(null); }}><Pencil size={14} /> ویرایش</button>}
            {selected.cancelled !== "yes" && selected.status === "pending" && <button className="btn btn-danger" onClick={() => setCancelling(selected)}><XCircle size={14} /> لغو حواله</button>}
            {selected.cancelled !== "yes" && (selected.status === "passed" || selected.status === "done") && <button className="btn" onClick={() => { setUndoing(selected); setSelected(null); }}><Undo2 size={14} /> برگرداندن به انتظار</button>}
            <button className="btn" onClick={() => setSelected(null)}>بستن</button>
          </>
        )}>
        {selected && (
          <div className="kv">
            <dt>نمبر حواله</dt><dd dir="ltr">{selected.rec_hawala_num}</dd>
            <dt>تاریخ</dt><dd><DateText value={selected.rec_hawala_date} /></dd>
            <dt>فرستنده</dt><dd>{selected.sender_name}</dd>
            <dt>گیرنده</dt><dd>{selected.reciever_name}</dd>
            <dt>از نمایندگی</dt><dd>{selected.from_account_name}</dd>
            <dt>به حساب</dt><dd>{selected.to_account_name || "—"}</dd>
            <dt>مبلغ</dt><dd>{selected.rec_ccy} — <span dir="ltr">{fmt(selected.rec_amount)}</span></dd>
            <dt>کمیشن</dt><dd dir="ltr">{fmt(selected.com)}</dd>
            <dt>ولایت</dt><dd>{selected.province || "—"}</dd>
            <dt>شرح</dt><dd style={{ fontWeight: 400 }}>{selected.description || "—"}</dd>
            {selected.sent_hawala_ref ? <><dt>حوالهٔ ارسالی</dt><dd dir="ltr">{selected.sent_hawala_ref}</dd></> : null}
            {selected.transfer_details ? <><dt>انتقال</dt><dd>{selected.transfer_details}</dd></> : null}
            <dt>وضعیت</dt><dd>{selected.status === "passed" ? "پاس‌شده" : selected.status === "pending" ? "در انتظار" : selected.status}</dd>
            <dt>ثبت‌کننده</dt><dd>{selected.user_name || "—"}</dd>
          </div>
        )}
      </Modal>

      <PassModal open={!!passing} onClose={() => setPassing(null)} hawala={passing} customers={customers}
        company={company} currencies={currencies} onDone={() => { setPassing(null); reload(); refresh(); }} />
      <Confirm open={!!batchConfirm} onClose={() => setBatchConfirm(null)}
        onConfirm={() => runBatchPass(batchConfirm?.to || "")} danger={false}
        title="اجرای گروهی حواله‌های دریافتی"
        confirmText={batchConfirm?.to ? "پاس به حساب" : "پاس/اجرا"}
        text={batchConfirm?.to
          ? <>{pickedPending.length} حوالهٔ در انتظار به حساب <b>{batchTargetName}</b> جمع شود؟ مبلغ هر حواله با ارز خودش قید می‌شود.</>
          : <>{pickedPending.length} حوالهٔ در انتظار به صورت نقد اجرا شود؟ این حواله‌ها در روزنامچهٔ نقدی حساب شرکت ثبت می‌شوند.</>} />
      <Confirm open={!!deleting} onClose={() => setDeleting(null)} onConfirm={remove}
        text={<>حوالهٔ نمبر <b>{deleting?.rec_hawala_num}</b> و همهٔ قیدهای استیتمنت آن حذف شود؟</>} />
      <Confirm open={!!cancelling} onClose={() => setCancelling(null)} onConfirm={cancel} confirmText="لغو حواله"
        title="لغو حوالهٔ دریافتی" text={<>حوالهٔ <b>{cancelling?.rec_hawala_num}</b> لغو شود؟ در تاریخ امروز سطر جدید «حواله کنسلی» در استیتمنت ثبت می‌شود و ماندهٔ حساب به حالت قبل برمی‌گردد؛ سابقهٔ اصلی باقی می‌ماند.</>} />
      <Confirm open={!!undoing} onClose={() => setUndoing(null)} onConfirm={undoPass} confirmText="برگرداندن به انتظار" danger={false}
        title="برگرداندن اجرای حواله" text={<>اجرای حوالهٔ <b>{undoing?.rec_hawala_num}</b> برگردانده شود؟ قیدهای اجرا و اثر دخل آن حذف می‌شوند و حواله دوباره در حالت انتظار قرار می‌گیرد.</>} />
      <HawalaEditModal open={!!editing} kind="rec" row={editing} currencies={currencies} customers={customers}
        company={company} onClose={() => setEditing(null)} onSaved={() => { reload(); refresh(); }} />
    </>
  );
}

export function RecModal({ open, onClose, currencies, customers, company, onSaved }: {
  open: boolean; onClose: () => void; currencies: any[]; customers: any[]; company: any; onSaved: () => void;
}) {
  const customerNames = useMemo(() => new Map((customers || []).map((c: any) => [c.uid, c.name_full])), [customers]);
  const currencyNames = useMemo(() => new Map(currencies.map((c: any) => [c.uid, c.name])), [currencies]);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [queue, setQueue] = useState<any[]>([]);
  const queueTableScope = useRef<HTMLDivElement>(null);
  const queueCols = useColumnVisibility("rec-queue");
  const queueLabels = ["تاریخ", "نمبر حواله", "فرستنده", "گیرنده", "مبلغ ارسالی", "نرخ", "مبلغ دریافتی", "از حساب", "به حساب", "کمیشن برد", "کمیشن رسید", "عملیات"];
  const defaultCcy = preferredCurrency(currencies);
  const blank = () => ({
    date: todaySql(), status: "pending", hawalaIsRate: "simple", recHawalaType: "rec_hawala_without_account",
    fromAccount: "", toAccount: "", hawalaNum: "", sender: "", receiver: "",
    sendCurrency: defaultCcy, sendAmount: "", recCurrency: defaultCcy, recAmount: "",
    rate: "1", formula: "multiply", commission: "", debitCommission: "",
    creditCommissionCurrency: defaultCcy, debitCommissionCurrency: defaultCcy,
    description: "", province: "", nic: "", nicCopy: "",
    senderInfoName: "", senderFather: "", senderMobile: "", senderAddress: "", senderTazkira: "",
    recieverInfoName: "", recieverFather: "", recieverMobile: "", recieverAddress: "", recieverTazkira: "",
  });
  const [f, setF] = useState<any>(blank());
  // نمبر حوالهٔ دریافتی هم برای هر نمایندگی جداگانه شمرده می‌شود؛ مبدأ همان
  // انتخاب «از حساب» است. کش و توکن مانند فرم ارسالی از رقابت جلوگیری می‌کنند.
  const numberCache = useRef<Record<string, string>>({});
  const numberToken = useRef(0);
  // هنگام بازشدن، فرم ابتدا باید به حالت خالی برگردد؛ تا آن لحظه افکت
  // نمایندگی نباید با مقدار قدیمی فرم شماره را عوض کند.
  const resetting = useRef(false);

  useEffect(() => {
    if (!open) return;
    setShowInfo(false);
    setQueue([]);
    numberCache.current = {};
    resetting.current = true;
    // فرم باید تمیز باز شود؛ در غیر این صورت نمایندگی/نمبر فرم قبلی تا
    // رسیدن درخواست باقی می‌ماند و شمارهٔ غلط نمایش داده می‌شد.
    setF({ ...blank(), hawalaNum: "" });
    const token = ++numberToken.current;
    nextNumber("recieved_hawala", "rec_hawala_num").then((n) => {
      if (numberToken.current !== token) return;
      setF((x: any) => (x.fromAccount || x.hawalaNum ? x : { ...x, hawalaNum: n }));
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (!f.fromAccount) { resetting.current = false; return; }
    if (resetting.current) return;
    const rep = f.fromAccount;
    const token = ++numberToken.current;
    const cached = numberCache.current[rep];
    if (cached) {
      setF((x: any) => (x.fromAccount === rep ? { ...x, hawalaNum: cached } : x));
      return;
    }
    nextHawalaNumber("rec", rep).then((n) => {
      if (numberToken.current !== token) return;
      numberCache.current[rep] = n;
      setF((x: any) => (x.fromAccount === rep ? { ...x, hawalaNum: n } : x));
    });
  }, [open, f.fromAccount]);

  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const isExchange = f.hawalaIsRate === "exchange";
  // حساب شرکت هم مجاز است (برای حواله‌های نقدی/داخلی) و در همین فهرست
  // می‌آید؛ سایر مشتریان عادی در این فهرست دیده نمی‌شوند.
  const companyOption = useMemo(() => {
    if (!company?.uid) return null;
    return (customers || []).find((c: any) => c.uid === company.uid)
      || { uid: company.uid, name_full: company.name, type: "company" };
  }, [customers, company]);
  const fromReps = useMemo(
    () => hawalaRepCustomers(customers, f.fromAccount, companyOption ? [companyOption] : []),
    [customers, f.fromAccount, companyOption]
  );
  const computedRec = useMemo(() => {
    if (!isExchange) return num(f.sendAmount);
    const r = num(f.rate);
    if (!r) return num(f.recAmount);
    return round2(f.formula === "multiply" ? num(f.sendAmount) * r : num(f.sendAmount) / r);
  }, [f.sendAmount, f.recAmount, f.rate, f.formula, isExchange]);

  const nameOf = (uid: string) => customerNames.get(uid) || uid || "—";
  const ccyName = (uid: string) => currencyNames.get(uid) || "—";

  function updateRow(index: number, patch: any) {
    setQueue((q) => q.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  }

  function updateCurrency(index: number, key: "sendCurrency" | "recCurrency", value: string) {
    setQueue((q) => q.map((r, i) => {
      if (i !== index) return r;
      const next = { ...r, [key]: value };
      if (key === "sendCurrency" && r.hawalaIsRate !== "exchange") next.recCurrency = value;
      return next;
    }));
  }

  function updateSendAmount(index: number, value: string) {
    setQueue((q) => q.map((r, i) => {
      if (i !== index) return r;
      return r.hawalaIsRate === "exchange"
        ? { ...r, sendAmount: value }
        : { ...r, sendAmount: value, recAmount: value };
    }));
  }

  function addRow() {
    if (!f.fromAccount) return toast.push("از حساب را انتخاب کنید", "error");
    if (!f.sender || !f.receiver) return toast.push("نام فرستنده و گیرنده ضروری است", "error");
    if (!f.hawalaNum) return toast.push("نمبر حواله ضروری است", "error");
    if (!num(f.sendAmount)) return toast.push("مبلغ دریافتی را وارد کنید", "error");
    // اگر کاربر مبلغ تبادله را دستی وارد کرده باشد، همان حفظ می‌شود؛
    // محاسبهٔ خودکار فقط وقتی است که فیلد خالی باشد.
    const manualRec = num(f.recAmount);
    setQueue((q) => [...q, { ...f, recAmount: isExchange ? (manualRec || computedRec) : num(f.sendAmount) }]);
    setF((x: any) => {
      const nextNum = String(Number(x.hawalaNum || 0) + 1);
      if (x.fromAccount) numberCache.current[x.fromAccount] = nextNum;
      return { ...x, hawalaNum: nextNum, sender: "", receiver: "", sendAmount: "", recAmount: "", commission: "", debitCommission: "", description: "" };
    });
  }

  async function submit() {
    if (!queue.length) return toast.push("حداقل یک حواله را به لیست اضافه کنید", "error");
    const invalid = queue.find((r) => !r.date || !r.fromAccount || !String(r.hawalaNum || "").trim() || !String(r.sender || "").trim() || !String(r.receiver || "").trim() || !num(r.sendAmount));
    if (invalid) return toast.push("تاریخ، نمایندگی، نمبر حواله، فرستنده، گیرنده و مبلغ هر ردیف را کامل کنید", "error");
    setBusy(true);
    try {
      const n = await createReceivedHawala(queue.map((r) => ({
        date: r.date, recHawalaType: r.recHawalaType, hawalaIsRate: r.hawalaIsRate,
        hawalaStatusType: r.recHawalaType === "rec_hawala_with_account" ? "hawala_status_account" : "hawala_status_cash",
        fromAccount: r.fromAccount, toAccount: r.toAccount || undefined,
        hawalaNum: r.hawalaNum, sender: r.sender, receiver: r.receiver,
        sendCurrency: r.sendCurrency, sendAmount: num(r.sendAmount),
        recCurrency: r.hawalaIsRate === "exchange" ? (r.recCurrency || r.sendCurrency) : r.sendCurrency,
        recAmount: r.hawalaIsRate === "exchange" ? num(r.recAmount) : num(r.sendAmount),
        rate: r.hawalaIsRate === "exchange" ? num(r.rate) : 1, formula: r.formula,
        commissionCurrency: r.creditCommissionCurrency || r.sendCurrency, commission: num(r.commission),
        debitCommissionCurrency: r.debitCommissionCurrency || r.sendCurrency, debitCommission: num(r.debitCommission),
        description: r.description, province: r.province, status: r.status, nic: r.nic, nicCopy: r.nicCopy,
        senderInfo: { name: r.senderInfoName, fatherName: r.senderFather, mobile: r.senderMobile, address: r.senderAddress, tazkira: r.senderTazkira },
        recieverInfo: { name: r.recieverInfoName, fatherName: r.recieverFather, mobile: r.recieverMobile, address: r.recieverAddress, tazkira: r.recieverTazkira },
      })));
      toast.push(`${n} حوالهٔ دریافتی ثبت شد`);
      setQueue([]);
      onSaved(); onClose();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={onClose} size="lg" title="ورودی حواله های دریافتی"
      footer={<button className="entry-submit" disabled={busy} onClick={submit}>{busy ? <span className="spinner light" /> : "ثبت"}</button>}>
      <div className="entry-modal">
        <div className="entry-grid">
          <Field label="نوع معامله">
            <select className="select" value={f.hawalaIsRate} onChange={(e) => set("hawalaIsRate", e.target.value)}>
              <option value="simple">ساده</option><option value="exchange">تبادله</option>
            </select>
          </Field>
          <Field label="نوع حواله">
            <select className="select" title="نوع حواله تعیین می‌کند که در روزنامچه نقد حساب شود یا نه"
              value={f.recHawalaType} onChange={(e) => set("recHawalaType", e.target.value)}>
              <option value="rec_hawala_without_account">نقد</option>
              <option value="rec_hawala_with_account">به حساب</option>
            </select>
          </Field>
          <Field label="ولایت"><input className="input" placeholder="ولایت" value={f.province} onChange={(e) => set("province", e.target.value)} /></Field>
          <Field label="جزئیات"><input className="input" placeholder="جزئیات" value={f.description} onChange={(e) => set("description", e.target.value)} /></Field>
        </div>

        <div className="entry-grid" style={{ marginTop: 10 }}>
          <Field label="نمبرحواله"><input className="input ltr" inputMode="numeric" value={f.hawalaNum} onChange={(e) => set("hawalaNum", e.target.value)} /></Field>
          <Field label="تاریخ"><DatePicker className="input ltr" value={f.date} onChange={(e) => set("date", e.target.value)} /></Field>
          <Field label={<>فرستنده <button type="button" className="ms-info-plus" title="Add More information!" onClick={() => setShowInfo((v) => !v)}>+</button></>}><input className="input" placeholder="احمدالله" value={f.sender} onChange={(e) => set("sender", e.target.value)} /></Field>
          <Field label={<>گیرنده <button type="button" className="ms-info-plus" title="Add More information!" onClick={() => setShowInfo((v) => !v)}>+</button></>}><input className="input" placeholder="اسدالله" value={f.receiver} onChange={(e) => set("receiver", e.target.value)} /></Field>
        </div>

        <div className="entry-grid entry-grid-2" style={{ marginTop: 14 }}>
          <div className="group-box" style={isExchange ? undefined : { gridColumn: "1 / -1" }}>
            <div className="group-box-head">Hawala Send Amount</div>
            <div className="entry-grid entry-grid-2">
              <Field label="از دریافتی">
                <select className="select" value={f.sendCurrency} onChange={(e) => { set("sendCurrency", e.target.value); if (!isExchange) set("recCurrency", e.target.value); }}>
                  <option value="">--انتخاب کنید--</option>
                  {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
                </select>
              </Field>
              <Field label="مبلغ دریافتی"><input className="input ltr" inputMode="decimal" placeholder="1000.00" value={f.sendAmount} onChange={(e) => set("sendAmount", e.target.value)} /></Field>
            </div>
          </div>
          {isExchange && (
            <div className="group-box">
              <div className="group-box-head">Hawala Received Amount</div>
              <div className="entry-grid entry-grid-2">
                <Field label="ارز تبادله">
                  <select className="select" value={f.recCurrency} onChange={(e) => set("recCurrency", e.target.value)}>
                    {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
                  </select>
                </Field>
                <Field label="مبلغ تبادله"><input className="input ltr" inputMode="decimal" placeholder="1000.00" value={f.recAmount || computedRec} onChange={(e) => set("recAmount", e.target.value)} /></Field>
              </div>
              <div className="entry-grid entry-grid-2" style={{ marginTop: 8 }}>
                <Field label="نرخ"><input className="input ltr" value={f.rate} onChange={(e) => set("rate", e.target.value)} /></Field>
                <Field label="فارمول">
                  <select className="select" value={f.formula} onChange={(e) => set("formula", e.target.value)}>
                    <option value="multiply">ضرب (×)</option><option value="divide">تقسیم (÷)</option>
                  </select>
                </Field>
              </div>
            </div>
          )}
        </div>

        <div className="entry-grid entry-grid-2" style={{ marginTop: 10 }}>
          <Field label="از حساب"><CustomerPicker customers={fromReps} value={f.fromAccount} onChange={(v) => { resetting.current = false; set("fromAccount", v); }} allowEmpty={false} /></Field>
          <Field label="به حساب"><CustomerPicker customers={customers} value={f.toAccount} onChange={(v) => set("toAccount", v)} /></Field>
        </div>
        <div className="entry-grid entry-grid-2" style={{ marginTop: 8 }}>
          <CustomerBalanceLine label="بیلانس حساب مبدأ" customer={f.fromAccount} currency={isExchange ? f.recCurrency : f.sendCurrency} />
          <CustomerBalanceLine label="بیلانس حساب مقصد" customer={f.toAccount} currency={isExchange ? f.recCurrency : f.sendCurrency} />
        </div>

        <div className="entry-grid" style={{ marginTop: 10, alignItems: "end" }}>
          <Field label="از کمیشن رسید">
            <select className="select" value={f.creditCommissionCurrency} onChange={(e) => set("creditCommissionCurrency", e.target.value)}>
              <option value="">--انتخاب--</option>
              {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="مبلغ"><input className="input ltr" inputMode="decimal" placeholder="0" value={f.commission} onChange={(e) => set("commission", e.target.value)} /></Field>
          <Field label="از کمیشن برد">
            <select className="select" value={f.debitCommissionCurrency} onChange={(e) => set("debitCommissionCurrency", e.target.value)}>
              <option value="">--انتخاب--</option>
              {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="مبلغ"><input className="input ltr" inputMode="decimal" placeholder="0" value={f.debitCommission} onChange={(e) => set("debitCommission", e.target.value)} /></Field>
        </div>

        {showInfo && (
          <>
            <div className="entry-grid entry-grid-3" style={{ marginTop: 10 }}>
              <Field label="تذکره"><input className="input ltr" placeholder="00900990990" value={f.nic} onChange={(e) => set("nic", e.target.value)} /></Field>
              <Field label="Upload Nic Copy">
                <label className="ms-file"><Upload size={15} /><span>{f.nicCopy || "No file chosen"}</span>
                  <input type="file" onChange={(e) => set("nicCopy", e.target.files?.[0]?.name || "")} /></label>
              </Field>
            </div>
            <div className="entry-grid entry-grid-2" style={{ marginTop: 12 }}>
              <div className="group-box">
                <div className="group-box-head">معلومات فرستنده</div>
                <div className="entry-grid entry-grid-2">
                  <Field label="تخلص"><input className="input" value={f.senderInfoName} onChange={(e) => set("senderInfoName", e.target.value)} /></Field>
                  <Field label="نام پدر"><input className="input" value={f.senderFather} onChange={(e) => set("senderFather", e.target.value)} /></Field>
                  <Field label="موبایل"><input className="input ltr" value={f.senderMobile} onChange={(e) => set("senderMobile", e.target.value)} /></Field>
                  <Field label="ادرس"><input className="input" value={f.senderAddress} onChange={(e) => set("senderAddress", e.target.value)} /></Field>
                  <Field label="تذکره"><input className="input ltr" value={f.senderTazkira} onChange={(e) => set("senderTazkira", e.target.value)} /></Field>
                </div>
              </div>
              <div className="group-box">
                <div className="group-box-head">معلومات گیرنده</div>
                <div className="entry-grid entry-grid-2">
                  <Field label="تخلص"><input className="input" value={f.recieverInfoName} onChange={(e) => set("recieverInfoName", e.target.value)} /></Field>
                  <Field label="نام پدر"><input className="input" value={f.recieverFather} onChange={(e) => set("recieverFather", e.target.value)} /></Field>
                  <Field label="موبایل"><input className="input ltr" value={f.recieverMobile} onChange={(e) => set("recieverMobile", e.target.value)} /></Field>
                  <Field label="ادرس"><input className="input" value={f.recieverAddress} onChange={(e) => set("recieverAddress", e.target.value)} /></Field>
                  <Field label="تذکره"><input className="input ltr" value={f.recieverTazkira} onChange={(e) => set("recieverTazkira", e.target.value)} /></Field>
                </div>
              </div>
            </div>
          </>
        )}

        <div className="entry-table-tools" style={{ marginTop: 12 }}>
          <button type="button" className="btn btn-primary" onClick={addRow}>Add</button>
          <ColumnMenu labels={queueLabels} hidden={queueCols.hidden} onToggle={queueCols.toggle}
            onReset={queueCols.reset} widths={queueCols.widths} onWidth={queueCols.setWidth}
            onResetWidths={queueCols.resetWidths} />
        </div>

        <div className="entry-table-wrap" ref={queueTableScope} style={{ marginTop: 10 }}>
          <ColumnHider scopeRef={queueTableScope} hidden={queueCols.hidden} widths={queueCols.widths} />
          <table className="tbl">
            <thead>
              <tr><th>Date</th><th>Hawala#</th><th>Sender</th><th>Receiver</th><th>Send/Amount</th><th>Rate</th><th>Received/Amount</th><th>From/Acc</th><th>To/Acc</th><th>Dr/Com</th><th>Cr/Com</th><th>Action</th></tr>
            </thead>
            <tbody>
              {queue.map((r, i) => (
                <tr key={i}>
                  <td>
                    <DatePicker
                      className="input ltr queue-input queue-date"
                      value={r.date}
                      onChange={(e) => updateRow(i, { date: e.target.value })}
                      style={{ width: 136 }}
                      title="تاریخ حواله"
                    />
                  </td>
                  <td><input className="input ltr queue-input num" inputMode="numeric" value={r.hawalaNum ?? ""} onChange={(e) => updateRow(i, { hawalaNum: e.target.value })} /></td>
                  <td><input className="input queue-input" value={r.sender ?? ""} onChange={(e) => updateRow(i, { sender: e.target.value })} /></td>
                  <td><input className="input queue-input" value={r.receiver ?? ""} onChange={(e) => updateRow(i, { receiver: e.target.value })} /></td>
                  <td className="ltr money">
                    <div className="queue-money">
                      <input className="input ltr queue-input money" inputMode="decimal" value={r.sendAmount ?? ""} onChange={(e) => updateSendAmount(i, e.target.value)} />
                      <select className="select queue-ccy" value={r.sendCurrency || ""} onChange={(e) => updateCurrency(i, "sendCurrency", e.target.value)}>
                        {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
                      </select>
                    </div>
                  </td>
                  <td className="ltr">{r.hawalaIsRate === "exchange" ? fmt(r.rate, 2) : "—"}</td>
                  <td className="ltr money">
                    {r.hawalaIsRate === "exchange"
                      ? <div className="queue-money">
                          <input className="input ltr queue-input money" inputMode="decimal" value={r.recAmount ?? ""} onChange={(e) => updateRow(i, { recAmount: e.target.value })} />
                          <select className="select queue-ccy" value={r.recCurrency || ""} onChange={(e) => updateCurrency(i, "recCurrency", e.target.value)}>
                            {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
                          </select>
                        </div>
                      : <span className="money-display">{fmt(r.sendAmount)}</span>}
                    {r.hawalaIsRate !== "exchange" && <small>{ccyName(r.sendCurrency)}</small>}
                  </td>
                  <td>{r.recHawalaType === "rec_hawala_without_account" ? company.name : nameOf(r.fromAccount)}</td>
                  <td>{nameOf(r.toAccount)}</td>
                  <td className="ltr">{fmt(r.debitCommission)}</td>
                  <td className="ltr">{fmt(r.commission)}</td>
                  <td><button className="act danger" type="button" onClick={() => setQueue((q) => q.filter((_, k) => k !== i))}><Trash2 size={12} /></button></td>
                </tr>
              ))}
              {!queue.length && <tr><td colSpan={12} style={{ color: "var(--m-muted)", padding: 16 }}>هنوز حواله‌ای به لیست اضافه نشده است</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
}
function PassModal({ open, onClose, hawala, customers, company, currencies, onDone }: {
  open: boolean; onClose: () => void; hawala: any; customers: any[]; company: any; currencies: any[]; onDone: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const blank = () => ({
    type: "hawala_status_account", isRate: "simple", account: company.uid, date: todaySql(),
    hawalaNum: "", sender: "", receiver: "", province: "", nic: "", mobile: "", description: "",
    formula: "divide", rate: "1", currency: "", recAmount: "", passCommission: "", passCommissionCurrency: "",
    nicCopy: "",
  });
  const [f, setF] = useState<any>(blank());
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));

  useEffect(() => {
    if (!open || !hawala) return;
    setF({
      ...blank(),
      account: company.uid,
      hawalaNum: String(hawala.rec_hawala_num ?? ""),
      sender: hawala.sender_name || "", receiver: hawala.reciever_name || "",
      province: hawala.province || "", nic: hawala.nic || "", mobile: hawala.mobile || "",
      description: hawala.description || "", rate: String(hawala.rate ?? "1"),
      type: String(hawala.hawala_status_type || "") || (isRecHawalaCash(hawala) ? "hawala_status_cash" : "hawala_status_account"),
      currency: hawala.rec_currency || hawala.send_currency || "",
      recAmount: String(hawala.rec_amount ?? hawala.send_amount ?? ""),
      passCommission: hawala.pass_commission ? String(hawala.pass_commission) : "",
      passCommissionCurrency: hawala.pass_commission_currency || "",
    });
  }, [open, hawala?.uid]);

  async function submit() {
    if (!f.account) return toast.push("به حساب را انتخاب کنید", "error");
    setBusy(true);
    try {
      await passReceivedHawala(hawala.uid, f.account, f.date, {
        nic: f.nic, mobile: f.mobile, description: f.description, province: f.province,
        hawalaStatusType: f.type === "hawala_status_account" ? "hawala_status_account" : "hawala_status_cash",
        rate: num(f.rate), recAmount: num(f.recAmount), recCurrency: f.currency,
        passCommission: num(f.passCommission), passCommissionCurrency: f.passCommissionCurrency || null,
        nicCopy: f.nicCopy || null, sender: f.sender, receiver: f.receiver,
      });
      toast.push("حواله به حساب پاس شد");
      onDone();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={onClose} size="lg" title="پاس کردن حواله به حساب"
      sub={hawala ? `حوالهٔ ${hawala.rec_hawala_num} — ${fmt(hawala.rec_amount)} ${hawala.rec_ccy}` : ""}
      footer={<><button className="btn btn-primary" disabled={busy} onClick={submit}>{busy ? <span className="spinner light" /> : <Send size={15} />} ثبت</button><button className="btn" onClick={onClose}>لغوه</button></>}>
      <div className="entry-modal">
        <div className="entry-grid entry-grid-4">
          <Field label="نوعیت">
            <select className="select" value={f.type} onChange={(e) => set("type", e.target.value)}>
              <option value="hawala_status_cash">نقده</option><option value="hawala_status_account">ازحساب</option>
            </select>
          </Field>
          <Field label="Transaction">
            <select className="select" value={f.isRate} onChange={(e) => set("isRate", e.target.value)}>
              <option value="simple">ساده</option><option value="exchange">تبادله</option>
            </select>
          </Field>
          <Field label="ازحساب"><input className="input" readOnly value={hawala?.from_account_name || hawala?.from_account || ""} /></Field>
          <Field label="مبلغ"><input className="input ltr" readOnly value={fmt(hawala?.rec_amount)} /></Field>
          <Field label="نمبرحواله"><input className="input ltr" value={f.hawalaNum} onChange={(e) => set("hawalaNum", e.target.value)} /></Field>
          <Field label="تاریخ"><DatePicker className="input ltr" value={f.date} onChange={(e) => set("date", e.target.value)} /></Field>
          <Field label="فرستنده"><input className="input" value={f.sender} onChange={(e) => set("sender", e.target.value)} /></Field>
          <Field label="گیرنده"><input className="input" value={f.receiver} onChange={(e) => set("receiver", e.target.value)} /></Field>
          <Field label="ولایت"><input className="input" value={f.province} onChange={(e) => set("province", e.target.value)} /></Field>
          <Field label="تذکره"><input className="input ltr" value={f.nic} onChange={(e) => set("nic", e.target.value)} /></Field>
          <Field label="موبایل"><input className="input ltr" value={f.mobile} onChange={(e) => set("mobile", e.target.value)} /></Field>
          <Field label="جزئیات"><input className="input" value={f.description} onChange={(e) => set("description", e.target.value)} /></Field>
          <Field label="فارمول">
            <select className="select" value={f.formula} onChange={(e) => set("formula", e.target.value)}>
              <option value="divide">تقسیم</option><option value="multiply">ضرب</option>
            </select>
          </Field>
          <Field label="نرخ"><input className="input ltr" value={f.rate} onChange={(e) => set("rate", e.target.value)} /></Field>
          <Field label="واحد پول">
            <select className="select" value={f.currency} onChange={(e) => set("currency", e.target.value)}>
              <option value="">--انتخاب-</option>
              {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="مبلغ"><input className="input ltr" value={f.recAmount} onChange={(e) => set("recAmount", e.target.value)} /></Field>
          <Field label="به حساب"><CustomerPicker customers={customers} value={f.account} onChange={(v) => set("account", v)} allowEmpty={false} /></Field>
          <Field label="Upload Nic Copy">
            <label className="ms-file"><Upload size={15} /><span>{f.nicCopy || "No file chosen"}</span>
              <input type="file" onChange={(e) => set("nicCopy", e.target.files?.[0]?.name || "")} /></label>
          </Field>
          <Field label="Passing Commission Currency">
            <select className="select" value={f.passCommissionCurrency} onChange={(e) => set("passCommissionCurrency", e.target.value)}>
              <option value="">Passing Commission Currency</option>
              {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="Passing Commission"><input className="input ltr" value={f.passCommission} onChange={(e) => set("passCommission", e.target.value)} /></Field>
        </div>
        <div className="notice warn" style={{ marginTop: 12 }}>
          <div>مبلغ به حساب انتخاب‌شده «جمع» خواهد شد. برای حساب شرکت، قید مخفی ثبت می‌شود.</div>
        </div>
      </div>
    </Modal>
  );
}
