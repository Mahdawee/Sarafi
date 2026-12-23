import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowLeftRight, Check, CheckCheck, Pencil, Plus, Printer, RotateCcw, Trash2, X, XCircle } from "lucide-react";
import { useApp, loadCustomersForPicker } from "../state/app";
import { useAsync, useDebounced, useTablePageSize } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { all, scalar } from "../db/database";
import { approvePendingTransactions, createTransactions, deleteByUid, nextNumber, setTransactionStatus } from "../db/accounting";
import {
  Confirm, CurrencySelect, CustomerPicker, DateText, Empty, ErrorBox, Field, Loading, Modal, PageHead,
  Pagination, SearchInput, SearchSelect, useToast,
  DatePicker,
} from "../components/ui";
import { ColumnHider, ColumnMenu, ExportTools, SortTh, useColumnVisibility, useTableSort } from "../components/DataTools";
import { CustomerBalanceLine } from "../components/BalanceHint";
import { fmt, num } from "../lib/format";
import { preferredCurrency } from "../lib/prefs";
import { todaySql } from "../db/util";
import { listOrderBy } from "../lib/listSort";
import { searchSql } from "../lib/search";
import { printPage } from "../lib/print";

export default function Transactions() {
  const { currencies, revision, refresh, company } = useApp();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = usePageMemory("transactions.q", "");
  const dq = useDebounced(q);
  const [status, setStatus] = usePageMemory("transactions.status", "");
  const [from, setFrom] = usePageMemory("transactions.from", "");
  const [to, setTo] = usePageMemory("transactions.to", "");
  const [currency, setCurrency] = usePageMemory("transactions.currency", "");
  const [account, setAccount] = usePageMemory("transactions.account", "");
  const [page, setPage] = usePageMemory("transactions.page", 1);
  const [pageSize, setPageSize] = useTablePageSize();
  const [open, setOpen] = useState(params.get("new") === "1");
  const [deleting, setDeleting] = useState<any>(null);
  const [editing, setEditing] = useState<any>(null);
  const [approveOpen, setApproveOpen] = useState(false);
  const [customers, setCustomers] = useState<any[]>([]);
  const tableScope = useRef<HTMLDivElement>(null);
  const colLabels = ["شماره", "تاریخ", "معامله #", "حساب بنام", "حساب جمع", "مبلغ بنام", "مبلغ جمع", "تفصیل", "وضعیت", "به ذریعه", "عملیات"];
  const cols = useColumnVisibility("transactions");

  useEffect(() => { loadCustomersForPicker().then(setCustomers); }, [revision]);
  const accountOptions = useMemo(() => (customers || []).map((c: any) => ({
    value: c.uid,
    label: c.name_full || `${c.firstname || ""} ${c.lastname || ""}`.trim(),
    sub: c.account ? `#${c.account}` : "",
  })), [customers]);
  const tableSort = useTableSort();
  const { data, loading, error, reload } = useAsync(async () => {
    const where = ["1=1"];
    const p: any[] = [];
    if (dq) {
      const clause = searchSql([
        "t.uid", "t.transaction_num", "t.transaction_date", "t.sorting_date_time",
        "t.transaction_type", "t.description", "t.status",
        "t.transaction_from_account", "t.transaction_from_account_name",
        "t.transaction_to_account", "t.transaction_to_account_name",
        "t.transaction_debit_account", "t.transaction_debit_account_name",
        "t.transaction_credit_account", "t.transaction_credit_account_name",
        "t.transaction_currency", "t.transaction_currency_name", "t.transaction_currency_symbol",
        "t.transaction_debit_currency", "t.transaction_debit_currency_name", "t.transaction_debit_currency_symbol",
        "t.transaction_debit_amount", "t.transaction_credit_currency", "t.transaction_credit_currency_name",
        "t.transaction_credit_currency_symbol", "t.transaction_credit_amount", "t.transaction_amount",
        "t.transaction_from_commission", "t.transaction_to_commission", "t.user_name",
      ], dq, p);
      if (clause) where.push(clause);
    }
    if (status) { where.push("t.status=?"); p.push(status); }
    if (from) { where.push("t.transaction_date >= ?"); p.push(from); }
    if (to) { where.push("t.transaction_date <= ?"); p.push(to); }
    if (currency) { where.push("t.transaction_currency=?"); p.push(currency); }
    if (account) { where.push("(t.transaction_from_account=? OR t.transaction_to_account=?)"); p.push(account, account); }
    const w = where.join(" AND ");
    const n = Number(await scalar<number>(`SELECT COUNT(*) FROM transactions t WHERE ${w}`, p) ?? 0);
    const pending = Number(await scalar<number>(`SELECT COUNT(*) FROM transactions WHERE LOWER(COALESCE(status,'pending'))='pending'`) ?? 0);
    const order = listOrderBy(tableSort.sort.key, tableSort.sort.dir, {
      transaction_date: "t.transaction_date", transaction_num: "t.transaction_num",
      transaction_from_account_name: "t.transaction_from_account_name",
      transaction_to_account_name: "t.transaction_to_account_name",
      transaction_debit_amount: "CAST(t.transaction_debit_amount AS REAL)",
      transaction_credit_amount: "CAST(t.transaction_credit_amount AS REAL)",
      description: "t.description", status: "t.status", user_name: "t.user_name",
    }, "t.id", "ORDER BY t.transaction_date DESC, t.id DESC");
    const rows = await all<any>(
      `SELECT t.*, c.name AS ccy FROM transactions t LEFT JOIN currencies c ON c.uid=t.transaction_currency
       WHERE ${w} ${order} LIMIT ? OFFSET ?`, [...p, pageSize, (page - 1) * pageSize]);
    return { rows, total: n, pages: Math.max(1, Math.ceil(n / pageSize)), pending };
  }, [dq, status, from, to, currency, account, page, pageSize, revision, tableSort.sort.key, tableSort.sort.dir]);
  useEffect(() => {
    const editUid = params.get("edit");
    if (!editUid) return;
    all<any>(`SELECT * FROM transactions WHERE uid=?`, [editUid]).then((rs) => {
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

  async function remove() {
    if (!deleting) return;
    try { await deleteByUid("Transaction", deleting.uid); toast.push("انتقال حذف شد"); setDeleting(null); reload(); refresh(); }
    catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }
  async function changeStatus(row: any, st: string) {
    try { await setTransactionStatus(row.uid, st); toast.push("وضعیت به‌روز شد"); reload(); refresh(); }
    catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }
  async function approvePending() {
    try {
      const n = await approvePendingTransactions();
      toast.push(n ? `${n} انتقال تأیید شد` : "انتقالی در انتظار نبود");
      setPage(1); reload(); refresh();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  return (
    <>
      <PageHead title="لیست انتقالات" desc="انتقال وجه بین حساب‌ها با ثبت کمیشن"
        actions={<>
          <button className="btn" disabled={!data?.pending} onClick={() => setApproveOpen(true)}
            title="تأیید همهٔ انتقالات در انتظار">
            <CheckCheck size={15} /> تأیید انتقالات{data?.pending ? ` (${fmt(data.pending)})` : ""}
          </button>
          <button className="btn" onClick={() => printPage()}><Printer size={15} /> چاپ</button>
          <button className="btn btn-primary" onClick={() => setOpen(true)}><Plus size={16} /> انتقال جدید</button>
        </>} />
      <div className="card">
        <div className="toolbar">
          <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="حساب مبدأ، مقصد یا شرح…" style={{ flex: 1, minWidth: 200 }} />
          <div style={{ width: 140 }}><SearchSelect value={status} onChange={(v) => { setStatus(v); setPage(1); }} allowEmpty emptyLabel="همه وضعیت‌ها"
            options={[{ value: "pending", label: "در انتظار" }, { value: "approved", label: "تأییدشده" }, { value: "done", label: "اجراشده" }, { value: "cancelled", label: "لغوشده" }]} /></div>
          <DatePicker className="input" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} style={{ width: 135 }} title="از تاریخ" />
          <DatePicker className="input" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} style={{ width: 135 }} title="تا تاریخ" />
          <div style={{ width: 150 }}><CurrencySelect value={currency} onChange={(v) => { setCurrency(v); setPage(1); }} currencies={currencies} includeAll /></div>
          <div style={{ width: 190 }}><SearchSelect value={account} onChange={(v) => { setAccount(v); setPage(1); }} allowEmpty emptyLabel="همه حساب‌ها"
            options={accountOptions} /></div>
          <ColumnMenu labels={colLabels} hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset} widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} />
          <ExportTools showPrint={false} scopeRef={tableScope} filename="transactions" title="تراکنش‌ها" />
          {(q || status || from || to || currency || account) && <button className="btn btn-sm btn-ghost" onClick={() => { setQ(""); setStatus(""); setFrom(""); setTo(""); setCurrency(""); setAccount(""); setPage(1); }}><X size={13} /> پاک کردن</button>}
        </div>
        {error && <ErrorBox error={error} onRetry={reload} />}
        {loading && !data ? <Loading /> : data ? (
          <>
            <ColumnHider scopeRef={tableScope} hidden={cols.hidden} widths={cols.widths} />
            <div className="table-wrap" ref={tableScope}>
              {data.rows.length ? (
                <table className="tbl">
                  <thead>
                    <tr>
                      <th style={{ width: 44 }}>شماره</th>
                      <SortTh label="تاریخ" col="transaction_date" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="معامله #" col="transaction_num" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="حساب بنام" col="transaction_from_account_name" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="حساب جمع" col="transaction_to_account_name" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="مبلغ بنام" col="transaction_debit_amount" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} className="ltr" />
                      <SortTh label="مبلغ جمع" col="transaction_credit_amount" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} className="ltr" />
                      <SortTh label="تفصیل" col="description" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="وضعیت" col="status" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="به ذریعه" col="user_name" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <th style={{ width: 132 }}>عملیات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data.rows || []).map((t, i) => (
                      <tr key={t.uid}>
                        <td>{(page - 1) * pageSize + i + 1}</td>
                        <td><DateText value={t.transaction_date} /></td>
                        <td><span className="chip gray" dir="ltr">{t.transaction_num || "—"}</span></td>
                        <td style={{ fontSize: 10.5 }}>{t.transaction_debit_account_name || t.transaction_from_account_name || "—"}</td>
                        <td style={{ fontSize: 10.5 }}>{t.transaction_credit_account_name || t.transaction_to_account_name || "—"}</td>
                        <td className="ltr money" style={{ color: "var(--red)" }}>
                          {fmt(t.transaction_debit_amount || t.transaction_amount)} <span style={{ fontSize: 9, color: "var(--muted-2)" }}>{t.transaction_debit_currency_name || t.ccy}</span>
                        </td>
                        <td className="ltr money" style={{ color: "var(--green)" }}>
                          {fmt(t.transaction_credit_amount || t.transaction_amount)} <span style={{ fontSize: 9, color: "var(--muted-2)" }}>{t.transaction_credit_currency_name || t.ccy}</span>
                        </td>
                        <td style={{ maxWidth: 210, fontSize: 10.5, color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={t.description || ""}>{t.description || "—"}</td>
                        <td>
                          {t.status === "approved" ? <span className="chip green">تأییدشده</span>
                            : t.status === "done" ? <span className="chip blue">اجراشده</span>
                              : t.status === "cancelled" ? <span className="chip red">لغو</span>
                                : <span className="chip amber">در انتظار</span>}
                        </td>
                        <td style={{ fontSize: 10.5, color: "var(--muted)" }}>{t.user_name || "—"}</td>
                        <td>
                          <div className="tbl-act">
                            {t.status === "pending" && <button className="act" title="تأیید" onClick={() => changeStatus(t, "approved")}><Check /></button>}
                            {t.status !== "cancelled" && <button className="act act-view" title="ویرایش" onClick={() => setEditing(t)}><Pencil /></button>}
                            {t.status !== "cancelled" && <button className="act" title="لغو انتقال" onClick={() => changeStatus(t, "cancelled")}><XCircle /></button>}
                            {t.status === "cancelled" && <button className="act act-view" title="بازگردانی" onClick={() => changeStatus(t, "approved")}><RotateCcw /></button>}
                            <button className="act danger" title="حذف" onClick={() => setDeleting(t)}><Trash2 /></button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <Empty title="انتقالی ثبت نشده" desc="اولین انتقال را ثبت کنید" />}
            </div>
            <Pagination page={page} pages={data.pages} total={data.total} onPage={setPage} label="انتقال" pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(1); }} />
          </>
        ) : null}
      </div>

      <TxModal open={open} onClose={() => setOpen(false)} currencies={currencies} customers={customers}
        onSaved={() => { reload(); refresh(); }} />
      <TxModal open={!!editing} initial={editing} onClose={() => setEditing(null)} currencies={currencies} customers={customers}
        onSaved={() => { reload(); refresh(); }} />
      <Confirm open={!!deleting} onClose={() => setDeleting(null)} onConfirm={remove}
        text="این انتقال و قیدهای حساب مرتبط حذف شوند؟" />
      <Confirm open={approveOpen} onClose={() => setApproveOpen(false)} onConfirm={approvePending}
        title="تأیید انتقالات" danger={false} confirmText="تأیید همه"
        text={<>
          {fmt(data?.pending || 0)} انتقال در انتظار در کل پایگاه داده تأیید شود؟
          قیدهای استیتمنت موجود دست‌نخورده می‌مانند و اگر قیدی برای انتقالی موجود نباشد، همان لحظه درج می‌شود.
        </>} />
    </>
  );
}

export function TxModal({ open, onClose, currencies, customers, onSaved, initial }: {
  open: boolean; onClose: () => void; currencies: any[]; customers: any[]; onSaved: () => void; initial?: any;
}) {
  const isEdit = !!initial;
  const customerNames = useMemo(() => new Map((customers || []).map((c: any) => [c.uid, c.name_full])), [customers]);
  const currencyNames = useMemo(() => new Map(currencies.map((c: any) => [c.uid, c.name])), [currencies]);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [queue, setQueue] = useState<any[]>([]);
  const queueTableScope = useRef<HTMLDivElement>(null);
  const queueCols = useColumnVisibility("transactions-queue");
  const queueLabels = ["ترانس #", "واحد پول", "بنام حساب", "مبلغ بنام", "کمیشن برد", "جمع حساب", "مبلغ جمع", "کمیشن رسید", "انجام دادن"];
  const emptyForm = () => ({
    date: todaySql(), num: "", currency: preferredCurrency(currencies), amount: "", fromAccount: "", toAccount: "",
    fromCommission: "", toCommission: "", description: "", status: "pending" as const,
  });
  const [f, setF] = useState<any>(emptyForm());
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));

  useEffect(() => {
    if (!open) return;
    if (initial) {
      setQueue([]);
      setF({
        date: initial.transaction_date || todaySql(),
        num: String(initial.transaction_num || ""),
        currency: initial.transaction_currency || preferredCurrency(currencies),
        amount: initial.transaction_amount ?? initial.transaction_debit_amount ?? "",
        fromAccount: initial.transaction_from_account || initial.transaction_debit_account || "",
        toAccount: initial.transaction_to_account || initial.transaction_credit_account || "",
        fromCommission: initial.transaction_from_commission ?? "",
        toCommission: initial.transaction_to_commission ?? "",
        description: initial.description || "",
        status: initial.status || "pending",
      });
      return;
    }
    setQueue([]);
    nextNumber("transactions", "transaction_num").then((n) => setF({ ...emptyForm(), num: n }));
  }, [open, initial]);

  const nameOf = (uid: string) => customerNames.get(uid) || uid || "—";

  function addRow() {
    if (!f.currency) return toast.push("واحد پول را انتخاب کنید", "error");
    if (!num(f.amount)) return toast.push("مبلغ را وارد کنید", "error");
    if (!f.fromAccount || !f.toAccount) return toast.push("حساب بنام و جمع را انتخاب کنید", "error");
    if (f.fromAccount === f.toAccount) return toast.push("حساب بنام و جمع نباید یکی باشد", "error");
    setQueue((q) => [...q, { ...f, amount: num(f.amount), fromCommission: num(f.fromCommission), toCommission: num(f.toCommission) }]);
    setF((x: any) => ({ ...x, amount: "", fromAccount: "", toAccount: "", fromCommission: "", toCommission: "", description: "" }));
  }

  async function submit() {
    if (isEdit) {
      if (!f.currency) return toast.push("واحد پول را انتخاب کنید", "error");
      if (!num(f.amount)) return toast.push("مبلغ را وارد کنید", "error");
      if (!f.fromAccount || !f.toAccount) return toast.push("حساب بنام و جمع را انتخاب کنید", "error");
      if (f.fromAccount === f.toAccount) return toast.push("حساب بنام و جمع نباید یکی باشد", "error");
      setBusy(true);
      try {
        await createTransactions([{
          date: f.date, transactionType: initial.transaction_type || undefined,
          num: f.num, currency: f.currency, amount: num(f.amount),
          fromAccount: f.fromAccount, toAccount: f.toAccount,
          fromCommission: num(f.fromCommission), toCommission: num(f.toCommission),
          description: f.description, status: f.status,
        }]);
        await deleteByUid("Transaction", initial.uid);
        toast.push("انتقال ویرایش شد");
        onSaved(); onClose();
      } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setBusy(false); }
      return;
    }
    if (!queue.length) return toast.push("حداقل یک معامله را به لیست اضافه کنید", "error");
    setBusy(true);
    try {
      const n = await createTransactions(queue.map((r) => ({
        date: r.date, num: r.num, currency: r.currency, amount: num(r.amount),
        fromAccount: r.fromAccount, toAccount: r.toAccount,
        fromCommission: num(r.fromCommission), toCommission: num(r.toCommission),
        description: r.description, status: r.status,
      })));
      toast.push(`${n} معامله ثبت شد`);
      setQueue([]);
      onSaved(); onClose();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setBusy(false); }
  }

  const ccyName = (uid: string) => currencyNames.get(uid) || "—";
  const totalFrom = queue.reduce((s, r) => s + num(r.fromCommission), 0);
  const totalTo = queue.reduce((s, r) => s + num(r.toCommission), 0);
  const fromAccountCount = new Set(queue.map((r) => r.fromAccount).filter(Boolean)).size;
  const toAccountCount = new Set(queue.map((r) => r.toAccount).filter(Boolean)).size;

  return (
    <Modal open={open} onClose={onClose} size="lg" title={isEdit ? "ویرایش انتقال" : "ورود معامله"}
      footer={<button className="entry-submit" disabled={busy || (!isEdit && !queue.length)} onClick={submit}>{busy ? <span className="spinner light" /> : isEdit ? "ذخیره تغییرات" : `ثبت (${queue.length.toLocaleString("fa-AF")})`}</button>}>
      <div className="entry-modal">
        <div className="entry-grid entry-grid-2" style={{ marginBottom: 12 }}>
          <CustomerBalanceLine label="بیلانس حساب مبدأ" customer={f.fromAccount} currency={f.currency} />
          <CustomerBalanceLine label="بیلانس حساب مقصد" customer={f.toAccount} currency={f.currency} />
        </div>

        <div className="entry-grid">
          <Field label="تاریخ"><DatePicker className="input ltr" value={f.date} onChange={(e) => set("date", e.target.value)} /></Field>
          <Field label="معامله #"><input className="input ltr" value={f.num} onChange={(e) => set("num", e.target.value)} /></Field>
          <Field label="کمیشن حساب بید"><input className="input ltr" inputMode="decimal" placeholder="0" value={f.fromCommission} onChange={(e) => set("fromCommission", e.target.value)} /></Field>
          <Field label="کمیشن حساب رسید"><input className="input ltr" inputMode="decimal" placeholder="0" value={f.toCommission} onChange={(e) => set("toCommission", e.target.value)} /></Field>
        </div>

        <div className="entry-grid" style={{ marginTop: 10 }}>
          <Field label="واحد پول">
            <select className="select" value={f.currency} onChange={(e) => set("currency", e.target.value)}>
              <option value="">--انتخاب--</option>
              {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="مبلغ"><input className="input ltr" inputMode="decimal" placeholder="مبلغ" value={f.amount} onChange={(e) => set("amount", e.target.value)} /></Field>
          <Field label="بنام از حساب مشتری"><CustomerPicker customers={customers} value={f.fromAccount} onChange={(v) => set("fromAccount", v)} allowEmpty={false} /></Field>
          <Field label="جمع به حساب مشتری"><CustomerPicker customers={customers} value={f.toAccount} onChange={(v) => set("toAccount", v)} allowEmpty={false} /></Field>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 42px", gap: 10, alignItems: "center", marginTop: 10 }}>
          <Field label="تفصیلات" style={{ margin: 0 }}>
            <textarea className="input" rows={2} placeholder="تفصیلات" value={f.description} onChange={(e) => set("description", e.target.value)} />
          </Field>
          <div className="warn-strip" style={{ padding: 9, justifyContent: "center" }} title="در صورت ناقص بودن معلومات هشدار داده می‌شود">
            <AlertTriangle size={18} />
          </div>
        </div>

        {!isEdit && (
          <>
        <div className={`queue-meter ${queue.length ? "active" : ""}`} aria-live="polite">
          <div className="queue-meter-main">
            <span className="queue-meter-num">{queue.length.toLocaleString("fa-AF")}</span>
            <div className="queue-meter-copy">
              <b>{queue.length ? "در انتظار ثبت" : "لیست خالی است"}</b>
              <small>معامله در ثبت چندگانهٔ بنام / جمع</small>
            </div>
          </div>
          <span className="queue-meter-chip debit"><i /> حساب بنام <b>{fromAccountCount.toLocaleString("fa-AF")}</b></span>
          <span className="queue-meter-chip credit"><i /> حساب جمع <b>{toAccountCount.toLocaleString("fa-AF")}</b></span>
        </div>

        <div className="entry-table-tools" style={{ marginTop: 10 }}>
          <button type="button" className="pill-add" style={{ margin: 0 }} onClick={addRow}>افزودن به لیست</button>
          <ColumnMenu labels={queueLabels} hidden={queueCols.hidden} onToggle={queueCols.toggle}
            onReset={queueCols.reset} widths={queueCols.widths} onWidth={queueCols.setWidth}
            onResetWidths={queueCols.resetWidths} />
        </div>

        <div className="entry-table-wrap" ref={queueTableScope}>
          <ColumnHider scopeRef={queueTableScope} hidden={queueCols.hidden} widths={queueCols.widths} />
          <table className="tbl">
            <thead>
              <tr><th>ترانس #</th><th>واحد پول</th><th>بنام حساب</th><th>مبلغ بنام</th><th>کمیشن برد</th><th>جمع   حساب</th><th>مبلغ جمع</th><th>کمیشن رسید</th><th>انجام دادن</th></tr>
            </thead>
            <tbody>
              {queue.map((r, i) => (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td>{ccyName(r.currency)}</td>
                  <td>{nameOf(r.fromAccount)}</td>
                  <td className="ltr money">{fmt(r.amount)}</td>
                  <td className="ltr">{fmt(r.fromCommission)}</td>
                  <td>{nameOf(r.toAccount)}</td>
                  <td className="ltr money">{fmt(r.amount)}</td>
                  <td className="ltr">{fmt(r.toCommission)}</td>
                  <td><button className="act danger" type="button" onClick={() => setQueue((q) => q.filter((_, k) => k !== i))}><Trash2 size={12} /></button></td>
                </tr>
              ))}
              {!queue.length && <tr><td colSpan={9} style={{ color: "var(--m-muted)", padding: 16 }}>هنوز معامله‌ای به لیست اضافه نشده است</td></tr>}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={4} className="stmt-foot-label" style={{ textAlign: "right" }}>توتل بنام مشتری</td>
                <td className="ltr">{fmt(totalFrom)}</td>
                <td colSpan={1} style={{ textAlign: "right" }}>توتل جمع مشتری</td>
                <td className="ltr">{fmt(totalTo)}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          </table>
        </div>
          </>
        )}
      </div>
    </Modal>
  );
}
