import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Plus, ReceiptText, Trash2, Eye, Pencil, X, Filter, Download, Search, UserPlus } from "lucide-react";
import { useApp, loadCustomersForPicker } from "../state/app";
import { useAsync, useDebounced, useTablePageSize } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { journalList } from "../db/queries";
import { all } from "../db/database";
import { createJournal, deleteByUid, round2, type JournalInput } from "../db/accounting";
import { assertQuota } from "../license/quota";
import {
  Confirm, CurrencySelect, CustomerPicker, DateText, Empty, ErrorBox, Field, Loading, Modal, Money,
  PageHead, Pagination, SearchInput, SearchSelect, useToast,
  DatePicker,
} from "../components/ui";
import { ColumnHider, ColumnMenu, SortTh, useColumnVisibility, useSortable } from "../components/DataTools";
import { EntryEditModal } from "../components/EntryEdit";
import { CustomerBalanceLine } from "../components/BalanceHint";
import { CustomerFormModal } from "../components/CustomerFormModal";
import { fmt, num } from "../lib/format";
import { preferredCurrency } from "../lib/prefs";
import { exportCsv, exportExcel } from "../lib/csv";
import { todaySql } from "../db/util";
import { formatCalendarTime } from "../lib/jalali";

type Row = {
  account: string; transType: "debit" | "credit"; journalType: "simple" | "exchange";
  currency: string; amount: string;
  paidCurrency: string; paidAmount: string; recCurrency: string; recAmount: string;
  rate: string; formula: "multiply" | "divide"; description: string;
};

export default function Journal() {
  const { currencies, revision, refresh, company } = useApp();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = usePageMemory("journal.q", "");
  const dq = useDebounced(q);
  const [type, setType] = usePageMemory("journal.type", "");
  const [currency, setCurrency] = usePageMemory("journal.currency", "");
  const [account, setAccount] = usePageMemory("journal.account", "");
  const [from, setFrom] = usePageMemory("journal.from", "");
  const [to, setTo] = usePageMemory("journal.to", "");
  const [page, setPage] = usePageMemory("journal.page", 1);
  const [pageSize, setPageSize] = useTablePageSize();
  const [open, setOpen] = useState(params.get("new") === "1");
  const [selected, setSelected] = useState<any>(null);
  const [deleting, setDeleting] = useState<any>(null);
  const [editing, setEditing] = useState<any>(null);
  const tableScope = useRef<HTMLDivElement>(null);
  const colLabels = ["#Sr", "تاریخ", "حساب", "جمع", "بنام", "شرح", "انجام"];
  const cols = useColumnVisibility("journal");

  const { data: customers } = useAsync(() => loadCustomersForPicker(), [], {});
  const accountOptions = useMemo(() => (customers || []).map((c: any) => ({
    value: c.uid,
    label: c.name_full || `${c.firstname || ""} ${c.lastname || ""}`.trim(),
    sub: c.account ? `#${c.account}` : "",
  })), [customers]);
  const { data, loading, error, reload } = useAsync(
    () => journalList({ q: dq, type, currency, account, from, to, page, pageSize }),
    [dq, type, currency, account, from, to, page, pageSize, revision]
  );
  // مرتب‌سازی فقط روی همان بازهٔ نمایش‌داده‌شده (صفحهٔ جاری) انجام می‌شود؛
  // offset/pagination دست‌نخورده می‌ماند و ترتیب صفحات دیگر عوض نمی‌شود.
  const sorted = useSortable<any>(data?.rows || []);
  useEffect(() => {
    const editUid = params.get("edit");
    if (!editUid) return;
    all<any>(`SELECT * FROM journal WHERE uid=?`, [editUid]).then((rs) => {
      if (rs[0]) {
        setEditing(rs[0]);
        params.delete("edit");
        setParams(params, { replace: true });
      }
    });
  }, [params]);

  useEffect(() => { if (params.get("new") === "1") { setOpen(true); params.delete("new"); setParams(params, { replace: true }); } }, [params]);

  function close() { setOpen(false); }

  async function exportAll(format: "csv" | "xls" = "csv") {
    try {
      const all = await journalList({ q: dq, type, currency, account, from, to, page: 1, pageSize: 100000 });
      const p = await (format === "csv" ? exportCsv : exportExcel)(`journal-${new Date().toISOString().slice(0, 10)}`, [
        { key: "id", title: "شماره" },
        { key: "journal_date", title: "تاریخ" },
        { key: "account_name", title: "حساب" },
        { key: "transaction_type", title: "نوع", value: (r: any) => r.transaction_type === "credit" ? "جمع" : "بنام" },
        { key: "ccy_name", title: "ارز" },
        { key: "paid_amount", title: "برد" },
        { key: "recieved_amount", title: "رسید" },
        { key: "journal_type", title: "نوع سند" },
        { key: "description", title: "شرح" },
      ], all.rows);
      if (p) toast.push(`${all.rows.length} سند ${format === "csv" ? "CSV" : "Excel"} ذخیره شد`);
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  async function remove() {
    if (!deleting) return;
    try {
      await deleteByUid("Journal", deleting.uid);
      toast.push("سند ژورنال حذف شد");
      setDeleting(null); setSelected(null); reload(); refresh();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  return (
    <>
      <PageHead
        title="جمع / بنام"
        desc="ثبت رسیدگی و بردگی حساب‌ها — دفتر ژورنال"
        actions={
          <>
            <button className="btn" onClick={() => exportAll("csv")}><Download size={15} /> CSV</button>
            <button className="btn" onClick={() => exportAll("xls")}><Download size={15} /> Excel</button>
            <button className="btn btn-primary" onClick={() => setOpen(true)}><Plus size={16} /> سند جدید</button>
          </>
        }
      />
      <div className="ms-filter-card">
        <div className="ms-filter-grid">
          <Field label="وارد کنید">
            <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="وارد کنید" />
          </Field>
          <Field label="واحد پول">
            <CurrencySelect value={currency} onChange={(v) => { setCurrency(v); setPage(1); }} currencies={currencies} includeAll />
          </Field>
          <Field label="حساب / مشتری">
            <SearchSelect value={account} onChange={(v) => { setAccount(v); setPage(1); }} allowEmpty emptyLabel="همه حساب‌ها"
              options={accountOptions} />
          </Field>
          <Field label="تایپ کنید">
            <select className="select" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }}>
              <option value="">--انتخاب کنید--</option>
              <option value="debit">بنام</option>
              <option value="credit">جمع</option>
            </select>
          </Field>
          <Field label="از تاریخ">
            <DatePicker className="input ltr" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
          </Field>
          <Field label="الی تاریخ">
            <DatePicker className="input ltr" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
          </Field>
          <Field label="به ترتیب">
            <select className="select" defaultValue="date_desc">
              <option value="date_desc">به تاریخ</option>
              <option value="alpha">به الفبا</option>
            </select>
          </Field>
        </div>
        <div className="ms-filter-actions">
          <ColumnMenu labels={colLabels} hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset} widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} />
          <button className="btn btn-primary ms-filter-btn" onClick={() => setPage(1)}><Search size={15} /> جستجو</button>
        </div>
      </div>

      <div className="card ms-list-card">
        {error && <ErrorBox error={error} onRetry={reload} />}
        {loading && !data ? <Loading /> : data ? (
          <>
            <ColumnHider scopeRef={tableScope} hidden={cols.hidden} widths={cols.widths} />
            <div className="table-wrap" ref={tableScope}>
              {data.rows.length ? (
                <table className="tbl">
                  <thead>
                    <tr>
                      <th style={{ width: 70 }}>#Sr</th>
                      <SortTh label="تاریخ" col="journal_date" sort={sorted.sort} onSort={(c) => { sorted.toggle(c); }} style={{ width: 120 }} />
                      <SortTh label="حساب" col="account_name" sort={sorted.sort} onSort={(c) => { sorted.toggle(c); }} />
                      <SortTh label="جمع" col="recieved_amount" sort={sorted.sort} onSort={(c) => { sorted.toggle(c); }} className="ltr" style={{ width: 120 }} />
                      <SortTh label="بنام" col="paid_amount" sort={sorted.sort} onSort={(c) => { sorted.toggle(c); }} className="ltr" style={{ width: 120 }} />
                      <SortTh label="شرح" col="description" sort={sorted.sort} onSort={(c) => { sorted.toggle(c); }} />
                      <th style={{ width: 112 }}>انجام</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sorted.rows.map((j, i) => {
                      const credit = j.transaction_type === "credit";
                      const ccyName = j.ccy_name || (credit ? j.recieved_currency : j.paid_currency) || "";
                      const time = formatCalendarTime(j.created_at);
                      return (
                        <tr key={j.uid} className={credit ? "ms-row-credit" : "ms-row-debit"}>
                          <td>{60000 + (page - 1) * pageSize + i + 1}</td>
                          <td>
                            <div className="ms-date-cell">
                              <DateText value={j.journal_date} />
                              {time && <span className="ms-time-chip">{time}</span>}
                            </div>
                          </td>
                          <td style={{ textAlign: "right" }}>
                            <div className="ms-account-cell">
                              <b>{j.account_name || j.firstname || "—"}</b>
                              <span>({j.lastname || j.ccy_name || ""})</span>
                            </div>
                          </td>
                          <td className="ltr">{credit ? fmt(j.recieved_amount) : "0.00"} <small>{credit ? ccyName : ""}</small></td>
                          <td className="ltr">{!credit ? fmt(j.paid_amount) : "0.00"} <small>{!credit ? ccyName : ""}</small></td>
                          <td style={{ maxWidth: 260, fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={j.description || ""}>{j.description || "—"}</td>
                          <td>
                            <div className="tbl-act">
                              <button className="act act-view" title="مشاهده" onClick={() => setSelected(j)}><Eye size={11} /></button>
                              <button className="act act-view" title="ویرایش" onClick={() => setEditing(j)}><Pencil size={11} /></button>
                              <button className="act act-del" title="حذف" onClick={() => setDeleting(j)}><Trash2 size={11} /></button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : <Empty title="سندی مطابق فلتر پیدا نشد" desc="فلترها را تغییر دهید یا سند جدید ثبت کنید" />}
            </div>
            <Pagination page={page} pages={data.pages} total={data.total} onPage={setPage} label="سند" pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(1); }} />
          </>
        ) : null}
      </div>

      <NewJournalModal open={open} onClose={close} currencies={currencies}
        company={company} customers={customers || []} onSaved={() => { reload(); refresh(); }} />

      <Modal open={!!selected} onClose={() => setSelected(null)} title="جزئیات سند ژورنال"
        sub={selected ? `سند ${selected.uid}` : ""}
        footer={selected && (
          <>
            <button className="btn btn-danger" onClick={() => { setDeleting(selected); setSelected(null); }}><Trash2 size={15} /> حذف سند</button>
            <button className="btn" onClick={() => setSelected(null)}>بستن</button>
          </>
        )}>
        {selected && (
          <div style={{ display: "grid", gap: 14 }}>
            <div className="kv">
              <dt>حساب</dt><dd>{selected.account_name}</dd>
              <dt>تاریخ</dt><dd><DateText value={selected.journal_date} /></dd>
              <dt>نوع</dt><dd>{selected.transaction_type === "credit" ? "جمع (رسیدگی)" : "بنام (بردگی)"}</dd>
              <dt>ارز</dt><dd>{selected.ccy_name}</dd>
              <dt>مبلغ</dt><dd dir="ltr">{fmt(selected.transaction_type === "credit" ? selected.recieved_amount : selected.paid_amount)}</dd>
              {selected.journal_type === "exchange" && <>
                <dt>مبلغ برد</dt><dd dir="ltr">{fmt(selected.paid_amount)}</dd>
                <dt>مبلغ رسید</dt><dd dir="ltr">{fmt(selected.recieved_amount)}</dd>
                <dt>نرخ</dt><dd dir="ltr">{fmt(selected.rate, 4)}</dd>
              </>}
              <dt>شرح</dt><dd style={{ fontWeight: 400 }}>{selected.description || "—"}</dd>
              <dt>ثبت‌کننده</dt><dd>{selected.user_name || "—"}</dd>
              <dt>مشکوک</dt><dd>{selected.mashkok === "yes" ? "بله" : "خیر"}</dd>
              <dt>ووچر</dt><dd style={{ direction: "ltr", fontSize: 10 }}>{selected.voucher_id}</dd>
            </div>
            <div className="notice info">
              <div>این سند در استیتمنت حساب به‌صورت {selected.transaction_type === "credit" ? "جمع" : "بنام"} ثبت شده است.</div>
            </div>
          </div>
        )}
      </Modal>

      <EntryEditModal open={!!editing} kind="journal" row={editing} currencies={currencies} customers={customers || []}
        onClose={() => setEditing(null)} onSaved={() => { reload(); refresh(); }} />
      <Confirm open={!!deleting} onClose={() => setDeleting(null)} onConfirm={remove}
        text={<>آیا از حذف سند <b>{deleting?.account_name}</b> با مبلغ <b dir="ltr">{fmt(deleting?.transaction_type === "credit" ? deleting?.recieved_amount : deleting?.paid_amount)}</b> مطمئن هستید؟ قیدهای استیتمنت مرتبط نیز حذف می‌شوند.</>} />
    </>
  );
}

export function NewJournalModal({ open, onClose, currencies, company, customers, onSaved }: {
  open: boolean; onClose: () => void; currencies: any[]; company: any; customers: any[]; onSaved: () => void;
}) {
  const { refresh } = useApp();
  const [newCustomers, setNewCustomers] = useState<any[]>([]);
  const [quickCustomerOpen, setQuickCustomerOpen] = useState(false);
  const allCustomers = useMemo(() => {
    const seen = new Set((customers || []).map((c: any) => c.uid));
    return [...(customers || []), ...newCustomers.filter((c) => !seen.has(c.uid))];
  }, [customers, newCustomers]);
  const customerNames = useMemo(() => new Map(allCustomers.map((c: any) => [c.uid, c.name_full])), [allCustomers]);
  const currencyNames = useMemo(() => new Map(currencies.map((c: any) => [c.uid, c.name])), [currencies]);
  const toast = useToast();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [date, setDate] = useState(todaySql());
  const [mashkok, setMashkok] = useState(false);
  const [comm, setComm] = useState(false);
  const [queue, setQueue] = useState<Row[]>([]);
  const queueTableScope = useRef<HTMLDivElement>(null);
  const queueCols = useColumnVisibility("journal-queue");
  const queueLabels = ["تایپ کردن", "حساب", "واحد پول", "مبلغ", "Details", "انجام"];
  const blank = (): Row => ({
    account: "", transType: "credit", journalType: "simple",
    currency: preferredCurrency(currencies), amount: "",
    paidCurrency: preferredCurrency(currencies), paidAmount: "", recCurrency: "", recAmount: "",
    rate: "1", formula: "multiply", description: "",
  });
  const [entry, setEntry] = useState<Row>(blank());
  const set = (k: keyof Row, v: any) => setEntry((x) => ({ ...x, [k]: v }));
  const isExchange = entry.journalType === "exchange";
  const computedRec = useMemo(() => {
    const rate = num(entry.rate);
    const paid = num(entry.paidAmount);
    if (!rate || !paid) return 0;
    return round2(entry.formula === "divide" ? paid / rate : paid * rate);
  }, [entry.rate, entry.formula, entry.paidAmount]);
  function changeKind(kind: "simple" | "exchange") {
    setEntry((x) => {
      // در حالت ساده فقط یک ارز داریم؛ هنگام رفتن به تبادله همان ارز را
      // «ارز برد» می‌کنیم تا انتخاب قبلی کاربر از دست نرود.
      const paid = x.currency || x.paidCurrency || preferredCurrency(currencies);
      const other = currencies.find((c: any) => c.uid !== paid)?.uid || "";
      const rec = x.recCurrency && x.recCurrency !== paid ? x.recCurrency : other;
      return {
        ...x,
        journalType: kind,
        currency: kind === "simple" ? (x.currency || paid) : x.currency,
        paidCurrency: kind === "exchange" ? paid : x.paidCurrency,
        recCurrency: kind === "exchange" ? rec : x.recCurrency,
      };
    });
  }

  useEffect(() => {
    if (!open) return;
    setDate(todaySql());
    setQueue([]);
    setEntry(blank());
    setMashkok(false); setComm(false);
  }, [open]);

  const nameOf = (uid: string) => customerNames.get(uid) || uid || "—";
  const ccyName = (uid: string) => currencyNames.get(uid) || "—";
  function quickCustomerSaved(customer: any) {
    if (!customer?.uid) return;
    setNewCustomers((list) => [...list.filter((c) => c.uid !== customer.uid), customer]);
    set("account", customer.uid);
    refresh();
  }

  function addRow() {
    if (!entry.account) return toast.push("حساب را انتخاب کنید", "error");
    if (isExchange) {
      if (!entry.paidCurrency || !entry.recCurrency) return toast.push("ارز برد و ارز رسید را انتخاب کنید", "error");
      if (entry.paidCurrency === entry.recCurrency) return toast.push("ارز برد و ارز رسید نباید یکی باشد", "error");
      const paid = num(entry.paidAmount);
      const rec = num(entry.recAmount) || computedRec;
      if (!paid || !rec) return toast.push("مبلغ برد و مبلغ رسید را وارد کنید", "error");
      setQueue((q) => [...q, { ...entry, paidAmount: String(paid), recAmount: String(rec) }]);
      setEntry({
        ...blank(), journalType: "exchange", transType: entry.transType, account: entry.account,
        paidCurrency: entry.paidCurrency, recCurrency: entry.recCurrency, rate: entry.rate, formula: entry.formula,
      });
      return;
    }
    if (!entry.currency) return toast.push("واحد پول را انتخاب کنید", "error");
    if (!num(entry.amount)) return toast.push("مبلغ را وارد کنید", "error");
    setQueue((q) => [...q, entry]);
    setEntry({ ...blank(), transType: entry.transType, currency: entry.currency, account: entry.account });
  }

  async function submit() {
    if (!queue.length) return toast.push("حداقل یک قلم را به لیست اضافه کنید", "error");
    setBusy(true);
    try {
      const payload: JournalInput[] = queue.map((r) => r.journalType === "exchange"
        ? {
          date, transType: r.transType, account: r.account, journalType: "exchange",
          paidCurrency: r.paidCurrency, paidAmount: num(r.paidAmount),
          recCurrency: r.recCurrency, recAmount: num(r.recAmount),
          rate: num(r.rate) || 1, formula: r.formula,
          description: r.description, mashkok, comm,
        }
        : {
          date, transType: r.transType, account: r.account, journalType: "simple",
          currency: r.currency, amount: num(r.amount), description: r.description, mashkok, comm,
        });
      await assertQuota("journal", payload.length);
      const count = await createJournal(payload);
      toast.push(`${count.toLocaleString("fa-AF")} سند ژورنال ثبت شد`);
      setQueue([]);
      onSaved(); onClose();
    } catch (e: any) {
      toast.push(String(e?.message || e), "error");
    } finally { setBusy(false); }
  }

  const totalCredit = queue.filter((r) => r.transType === "credit").reduce((s, r) => s + num(r.amount), 0);
  const totalDebit = queue.filter((r) => r.transType === "debit").reduce((s, r) => s + num(r.amount), 0);
  const creditCount = queue.filter((r) => r.transType === "credit").length;
  const debitCount = queue.filter((r) => r.transType === "debit").length;

  return (
    <>
    <Modal open={open} onClose={onClose} size="lg" title="مطلب ثبت شده در روزنامه، فلم روزنامه، دفتر روزنامه">
      <div className="entry-modal">
        <div className="entry-grid entry-grid-2" style={{ marginBottom: 10 }}>
          {isExchange ? (
            <>
              <CustomerBalanceLine label="بیلانس حساب — ارز برد" customer={entry.account} currency={entry.paidCurrency} />
              <CustomerBalanceLine label="بیلانس حساب — ارز رسید" customer={entry.account} currency={entry.recCurrency} />
            </>
          ) : (
            <CustomerBalanceLine label="بیلانس مشتری" customer={entry.account} currency={entry.currency} />
          )}
          <div className="entry-balance-line"><span>نوعیت</span><b>{entry.transType === "credit" ? "جمع" : "بنام"}</b></div>
        </div>

        <div className="entry-grid entry-grid-4">
          <Field label="تاریخ"><DatePicker className="input ltr" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="نوع سند">
            <select className="select" value={entry.journalType} onChange={(e) => changeKind(e.target.value as "simple" | "exchange")}>
              <option value="simple">ساده</option>
              <option value="exchange">تبادله</option>
            </select>
          </Field>
          <Field label="تایپ کردن">
            <select className="select" value={entry.transType} onChange={(e) => set("transType", e.target.value)}>
              <option value="credit">جمع</option>
              <option value="debit">بنام</option>
            </select>
          </Field>
          <Field label="حساب">
            <div className="customer-inline-add">
              <CustomerPicker customers={allCustomers} value={entry.account} onChange={(v) => set("account", v)} allowEmpty={false} />
              <button type="button" className="btn btn-sm" title="مشتری جدید" onClick={() => setQuickCustomerOpen(true)}>
                <UserPlus size={14} /> مشتری جدید
              </button>
            </div>
          </Field>
        </div>

        {isExchange ? (
          <>
            <div className="entry-grid entry-grid-4" style={{ marginTop: 10 }}>
              <Field label="ارز برد">
                <select className="select" value={entry.paidCurrency} onChange={(e) => set("paidCurrency", e.target.value)}>
                  <option value="">--انتخاب--</option>
                  {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
                </select>
              </Field>
              <Field label="مبلغ برد"><input className="input ltr" inputMode="decimal" placeholder="0" value={entry.paidAmount} onChange={(e) => set("paidAmount", e.target.value)} /></Field>
              <Field label="ارز رسید">
                <select className="select" value={entry.recCurrency} onChange={(e) => set("recCurrency", e.target.value)}>
                  <option value="">--انتخاب--</option>
                  {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
                </select>
              </Field>
              <Field label="مبلغ رسید"><input className="input ltr" inputMode="decimal" placeholder={computedRec ? fmt(computedRec) : "0"} value={entry.recAmount} onChange={(e) => set("recAmount", e.target.value)} /></Field>
            </div>
            <div className="entry-grid entry-grid-4" style={{ marginTop: 10 }}>
              <Field label="نرخ"><input className="input ltr" inputMode="decimal" placeholder="1" value={entry.rate} onChange={(e) => set("rate", e.target.value)} /></Field>
              <Field label="فارمول">
                <select className="select" value={entry.formula} onChange={(e) => set("formula", e.target.value as "multiply" | "divide")}>
                  <option value="multiply">ضرب (×)</option>
                  <option value="divide">تقسیم (÷)</option>
                </select>
              </Field>
              <Field label="شرح"><input className="input" placeholder="شرح" value={entry.description} onChange={(e) => set("description", e.target.value)} /></Field>
            </div>
          </>
        ) : (
          <div className="entry-grid entry-grid-3" style={{ marginTop: 10 }}>
            <Field label="واحد پول">
              <select className="select" value={entry.currency} onChange={(e) => set("currency", e.target.value)}>
                <option value="">--انتخاب--</option>
                {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
              </select>
            </Field>
            <Field label="مبلغ"><input className="input ltr" inputMode="decimal" placeholder="مبلغ" value={entry.amount} onChange={(e) => set("amount", e.target.value)} /></Field>
            <Field label="شرح"><input className="input" placeholder="شرح" value={entry.description} onChange={(e) => set("description", e.target.value)} /></Field>
          </div>
        )}

        <div className="check-strip" style={{ marginTop: 12 }}>
          <label><input type="checkbox" checked={mashkok} onChange={(e) => setMashkok(e.target.checked)} /> همین معامله مشکوک است؟</label>
          <label><input type="checkbox" checked={comm} onChange={(e) => setComm(e.target.checked)} /> همین معامله مربوط کمیشن است؟</label>
        </div>

        <div className={`queue-meter ${queue.length ? "active" : ""}`} aria-live="polite">
          <div className="queue-meter-main">
            <span className="queue-meter-num">{queue.length.toLocaleString("fa-AF")}</span>
            <div className="queue-meter-copy">
              <b>{queue.length ? "در انتظار ثبت" : "لیست خالی است"}</b>
              <small>معامله در ثبت چندگانهٔ جمع / بنام</small>
            </div>
          </div>
          <span className="queue-meter-chip credit"><i /> جمع <b>{creditCount.toLocaleString("fa-AF")}</b></span>
          <span className="queue-meter-chip debit"><i /> بنام <b>{debitCount.toLocaleString("fa-AF")}</b></span>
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
            <thead><tr><th>تایپ کردن</th><th>حساب</th><th>واحد پول</th><th>مبلغ</th><th>Details</th><th>انجام</th></tr></thead>
            <tbody>
              {queue.map((r, i) => (
                <tr key={i} className={r.transType === "credit" ? "ms-row-credit" : "ms-row-debit"}>
                  <td><span className={`chip ${r.transType === "credit" ? "green" : "red"}`}>{r.transType === "credit" ? "جمع" : "بنام"}</span></td>
                  <td>{nameOf(r.account)}</td>
                  <td>{r.journalType === "exchange" ? `${ccyName(r.paidCurrency)} / ${ccyName(r.recCurrency)}` : ccyName(r.currency)}</td>
                  <td className="ltr money">{r.journalType === "exchange" ? `${fmt(r.paidAmount)} → ${fmt(r.recAmount)}` : fmt(r.amount)}</td>
                  <td style={{ maxWidth: 220, color: "var(--m-muted)" }}>{r.description || "—"}</td>
                  <td><button className="act danger" type="button" onClick={() => setQueue((q) => q.filter((_, k) => k !== i))}><Trash2 size={12} /></button></td>
                </tr>
              ))}
              {!queue.length && <tr><td colSpan={6} style={{ color: "var(--m-muted)", padding: 16 }}>هنوز قلمی به لیست اضافه نشده است</td></tr>}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3} style={{ textAlign: "right" }}>توتل بنام مشتری:</td>
                <td className="ltr">{fmt(totalDebit)}</td>
                <td colSpan={2} style={{ textAlign: "left" }}>توتل جمع مشتری: <b className="ltr">{fmt(totalCredit)}</b></td>
              </tr>
            </tfoot>
          </table>
        </div>
        <button type="button" className="entry-submit" style={{ marginTop: 10 }} disabled={busy || !queue.length} onClick={submit}>
          {busy ? <span className="spinner light" /> : <>ثبت{queue.length ? ` (${queue.length.toLocaleString("fa-AF")})` : ""}</>}
        </button>
      </div>
    </Modal>
    <CustomerFormModal open={quickCustomerOpen} quick temporaryDefault onClose={() => setQuickCustomerOpen(false)}
      onSaved={quickCustomerSaved} branchId={company?.branchId} />
    </>
  );
}
