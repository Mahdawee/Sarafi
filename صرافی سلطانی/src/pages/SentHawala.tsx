import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ArrowUpFromLine, Download, Eye, Pencil, Plus, Printer, Send, Trash2, X, XCircle } from "lucide-react";
import { useApp, loadCustomersForPicker } from "../state/app";
import { useAsync, useDebounced, useTablePageSize } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { hawalaList } from "../db/queries";
import { all } from "../db/database";
import { cancelSentHawala, createSentHawala, deleteByUid, nextHawalaNumber, nextNumber, round2 } from "../db/accounting";
import {
  Confirm, CurrencySelect, CustomerPicker, DateText, Empty, ErrorBox, Field, Loading, Modal, PageHead,
  Pagination, SearchInput, SearchSelect, useToast,
  DatePicker,
} from "../components/ui";
import { ColumnHider, ColumnMenu, SortTh, useColumnVisibility, useSortable } from "../components/DataTools";
import { HawalaEditModal } from "../components/HawalaEdit";
import { CustomerBalanceLine } from "../components/BalanceHint";
import { fmt, num } from "../lib/format";
import { preferredCurrency } from "../lib/prefs";
import { hawalaRepCustomers } from "../lib/hawala";
import { exportCsv, exportExcel } from "../lib/csv";
import { todaySql } from "../db/util";
import { printPage } from "../lib/print";

export default function SentHawala() {
  const { currencies, revision, refresh, company } = useApp();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = usePageMemory("sent-hawala.q", "");
  const dq = useDebounced(q);
  const [status, setStatus] = usePageMemory("sent-hawala.status", params.get("status") || "", { reset: params.has("status") });
  const [from, setFrom] = usePageMemory("sent-hawala.from", "");
  const [to, setTo] = usePageMemory("sent-hawala.to", "");
  const [currency, setCurrency] = usePageMemory("sent-hawala.currency", "");
  const [account, setAccount] = usePageMemory("sent-hawala.account", "");
  const [page, setPage] = usePageMemory("sent-hawala.page", 1);
  const [pageSize, setPageSize] = useTablePageSize();
  const [open, setOpen] = useState(params.get("new") === "1");
  const [selected, setSelected] = useState<any>(null);
  const [deleting, setDeleting] = useState<any>(null);
  const [cancelling, setCancelling] = useState<any>(null);
  const [editing, setEditing] = useState<any>(null);
  const [customers, setCustomers] = useState<any[]>([]);
  const tableScope = useRef<HTMLDivElement>(null);
  const colLabels = ["#", "تاریخ", "فرستنده", "گیرنده", "ولایت", "از حساب", "به حساب", "#حواله", "مبلغ", "نرخ", "مبلغ تبادله", "کمیشن", "کمیشن برد", "تفصیل", "سند", "معلومات", "وضعیت", "ثبت‌کننده", "عملیات"];
  const cols = useColumnVisibility("sent-hawala");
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
  const { data, loading, error, reload } = useAsync(
    () => hawalaList("sent", { q: dq, status, from, to, currency, account, page, pageSize }),
    [dq, status, from, to, currency, account, page, pageSize, revision]
  );
  const sorted = useSortable<any>(data?.rows || []);
  useEffect(() => {
    const editUid = params.get("edit");
    if (!editUid) return;
    all<any>(`SELECT * FROM sent_hawala WHERE uid=?`, [editUid]).then((rs) => {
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
    try { await deleteByUid("Sent Hawala", deleting.uid); toast.push("حواله حذف شد"); setDeleting(null); reload(); refresh(); }
    catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  async function exportRows(format: "csv" | "xls") {
    try {
      const res = await hawalaList("sent", { q: dq, status, from, to, currency, account, page: 1, pageSize: 100000 });
      const columns = [
        { key: "hawala_date", title: "تاریخ" },
        { key: "hawala_num", title: "نمبر حواله" },
        { key: "sender_name", title: "فرستنده" },
        { key: "reciever_name", title: "گیرنده" },
        { key: "province", title: "ولایت" },
        { key: "from_account_name", title: "از حساب" },
        { key: "to_account_name", title: "به حساب" },
        { key: "send_amount", title: "مبلغ" },
        { key: "send_currency_name", title: "ارز" },
        { key: "rate", title: "نرخ" },
        { key: "recieved_amount", title: "مبلغ تبادله" },
        { key: "credit_commission", title: "کمیشن" },
        { key: "debit_commission", title: "کمیشن برد" },
        { key: "status", title: "وضعیت" },
        { key: "description", title: "تفصیل" },
      ];
      const name = `sent-hawala-${new Date().toISOString().slice(0, 10)}`;
      await (format === "csv" ? exportCsv : exportExcel)(name, columns, res.rows, "حواله‌های ارسالی");
      toast.push(`خروجی ${format === "csv" ? "CSV" : "Excel"} ذخیره شد`);
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  async function cancel() {
    if (!cancelling) return;
    try {
      await cancelSentHawala(cancelling.uid);
      toast.push("حواله لغو شد و قیدهای آن برداشته شد");
      setCancelling(null); setSelected(null); reload(); refresh();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  return (
    <>
      <PageHead title="لیست حواله های ارسالی" desc="حواله‌های صادره از صندوق یا حساب مشتریان"
        actions={<>
          <button className="btn" onClick={() => printPage()}><Printer size={15} /> چاپ</button>
          <button className="btn" onClick={() => exportRows("csv")}><Download size={15} /> CSV</button>
          <button className="btn" onClick={() => exportRows("xls")}><Download size={15} /> Excel</button>
          <button className="btn btn-primary" onClick={() => setOpen(true)}><Plus size={16} /> حوالهٔ جدید</button>
        </>} />

      <div className="card">
        <div className="toolbar">
          <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="جستجوی نمبر حواله، فرستنده یا گیرنده…" style={{ flex: 1, minWidth: 200 }} />
          <div style={{ width: 140 }}><SearchSelect value={status} onChange={(v) => { setStatus(v); setPage(1); }} allowEmpty emptyLabel="همه وضعیت‌ها"
            options={[{ value: "passed", label: "پاس‌شده" }, { value: "pending", label: "در انتظار" }, { value: "cancelled", label: "لغوشده" }]} /></div>
          <DatePicker className="input" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} style={{ width: 135 }} />
          <DatePicker className="input" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} style={{ width: 135 }} title="تا تاریخ" />
          <div style={{ width: 150 }}><CurrencySelect value={currency} onChange={(v) => { setCurrency(v); setPage(1); }} currencies={currencies} includeAll /></div>
          <div style={{ width: 190 }}><SearchSelect value={account} onChange={(v) => { setAccount(v); setPage(1); }} allowEmpty emptyLabel="همه حساب‌ها"
            options={accountOptions} /></div>
          <ColumnMenu labels={colLabels} hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset} widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} />
          {(q || status || from || to || currency || account) && <button className="btn btn-sm btn-ghost" onClick={() => { setQ(""); setStatus(""); setFrom(""); setTo(""); setCurrency(""); setAccount(""); setPage(1); }}><X size={13} /> پاک کردن</button>}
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
                      <th style={{ width: 42 }}>#</th>
                      <SortTh label="تاریخ" col="hawala_date" sort={sorted.sort} onSort={sorted.toggle} />
                      <SortTh label="فرستنده" col="sender_name" sort={sorted.sort} onSort={sorted.toggle} />
                      <SortTh label="گیرنده" col="reciever_name" sort={sorted.sort} onSort={sorted.toggle} />
                      <SortTh label="ولایت" col="province" sort={sorted.sort} onSort={sorted.toggle} />
                      <SortTh label="از حساب" col="from_account_name" sort={sorted.sort} onSort={sorted.toggle} />
                      <SortTh label="به حساب" col="to_account_name" sort={sorted.sort} onSort={sorted.toggle} />
                      <SortTh label="#حواله" col="hawala_num" sort={sorted.sort} onSort={sorted.toggle} className="ltr" />
                      <SortTh label="مبلغ" col="send_amount" sort={sorted.sort} onSort={sorted.toggle} className="ltr" />
                      <SortTh label="نرخ" col="rate" sort={sorted.sort} onSort={sorted.toggle} className="ltr" />
                      <SortTh label="مبلغ تبادله" col="recieved_amount" sort={sorted.sort} onSort={sorted.toggle} className="ltr" />
                      <SortTh label="کمیشن" col="credit_commission" sort={sorted.sort} onSort={sorted.toggle} className="ltr" />
                      <SortTh label="کمیشن برد" col="debit_commission" sort={sorted.sort} onSort={sorted.toggle} className="ltr" />
                      <SortTh label="تفصیل" col="description" sort={sorted.sort} onSort={sorted.toggle} />
                      <th>سند</th><th>معلومات</th>
                      <SortTh label="وضعیت" col="status" sort={sorted.sort} onSort={sorted.toggle} />
                      <SortTh label="ثبت‌کننده" col="user_name" sort={sorted.sort} onSort={sorted.toggle} />
                      <th style={{ width: 132 }}>عملیات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sorted.rows.map((h, i) => (
                      <tr key={h.uid}
                        className={h.cancelled === "yes" || h.status === "cancelled" ? "row-cancelled" : h.status === "passed" ? "row-passed" : h.status === "pending" ? "row-pending" : ""}>
                        <td>{(page - 1) * 25 + i + 1}</td>
                        <td><DateText value={h.hawala_date} /></td>
                        <td style={{ fontWeight: 700 }}>{h.sender_name || "—"}</td>
                        <td>{h.reciever_name || "—"}</td>
                        <td>{h.province || "—"}</td>
                        <td style={{ fontSize: 10.5 }}>{h.from_account_name || (h.hawala_type === "sent_hawala_cash" ? "صندوق شرکت" : "—")}</td>
                        <td style={{ fontSize: 10.5 }}>{h.to_account_name || "—"}</td>
                        <td><span className="chip gray" dir="ltr">{h.hawala_num}</span></td>
                        <td className="ltr money">{fmt(h.send_amount)} <span style={{ fontSize: 9, color: "var(--muted-2)" }}>{h.send_ccy}</span></td>
                        <td className="ltr">{h.rate ? fmt(h.rate, 4) : "—"}</td>
                        <td className="ltr">{fmt(h.recieved_amount)} <span style={{ fontSize: 9, color: "var(--muted-2)" }}>{h.rec_ccy}</span></td>
                        <td className="ltr" style={{ color: "var(--green)" }}>{fmt(h.credit_commission)}</td>
                        <td className="ltr" style={{ color: "var(--red)" }}>{fmt(h.debit_commission)}</td>
                        <td style={{ maxWidth: 190, fontSize: 10.5, color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={h.description || ""}>{h.description || "—"}</td>
                        <td>{h.hawala_doc ? <span className="chip blue">دارد</span> : "—"}</td>
                        <td style={{ fontSize: 10 }}>{h.sender_info_mobile || h.status_details || "—"}</td>
                        <td>
                          {h.status === "passed" ? <span className="chip green">اجرا شده</span>
                            : h.status === "cancelled" ? <span className="chip red">لغو</span>
                              : <span className="chip amber">در انتظار</span>}
                        </td>
                        <td style={{ fontSize: 10.5, color: "var(--muted)" }}>{h.user_name || "—"}</td>
                        <td>
                          <div className="tbl-act">
                            <button className="act" title="مشاهده" onClick={() => setSelected(h)}><Eye /></button>
                            {h.status !== "cancelled" && <button className="act act-view" title="ویرایش" onClick={() => setEditing(h)}><Pencil /></button>}
                            {h.status !== "cancelled" && <button className="act" title="لغو حواله" onClick={() => setCancelling(h)}><XCircle /></button>}
                            <button className="act danger" title="حذف" onClick={() => setDeleting(h)}><Trash2 /></button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      {footSpan(0, 7, "جمله", undefined, { fontWeight: 900 })}
                      {footCell(8, fmt(data.rows.reduce((a: number, r: any) => a + num(r.send_amount), 0)), "ltr", { fontWeight: 900 })}
                      {footSpan(9, 9)}
                      {footCell(10, fmt(data.rows.reduce((a: number, r: any) => a + num(r.recieved_amount), 0)), "ltr", { fontWeight: 900 })}
                      {footCell(11, fmt(data.rows.reduce((a: number, r: any) => a + num(r.credit_commission), 0)), "ltr", { fontWeight: 900 })}
                      {footCell(12, fmt(data.rows.reduce((a: number, r: any) => a + num(r.debit_commission), 0)), "ltr", { fontWeight: 900 })}
                      {footSpan(13, 18)}
                    </tr>
                  </tfoot>
                </table>
              ) : <Empty title="حواله‌ای پیدا نشد" desc="با دکمهٔ حوالهٔ جدید شروع کنید" />}
            </div>
            <Pagination page={page} pages={data.pages} total={data.total} onPage={setPage} label="حواله" pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(1); }} />
          </>
        ) : null}
      </div>

      <SentModal open={open} onClose={() => setOpen(false)} currencies={currencies} customers={customers}
        company={company} onSaved={() => { reload(); refresh(); }} />

      <Modal open={!!selected} onClose={() => setSelected(null)} title="جزئیات حوالهٔ ارسالی" sub={selected?.uid}
        footer={<>
          {selected?.status !== "cancelled" && <button className="btn btn-primary" onClick={() => { setEditing(selected); setSelected(null); }}><Pencil size={14} /> ویرایش</button>}
          {selected?.status !== "cancelled" && <button className="btn" onClick={() => { setCancelling(selected); setSelected(null); }}><XCircle size={14} /> لغو</button>}
          <button className="btn btn-danger" onClick={() => { setDeleting(selected); setSelected(null); }}><Trash2 size={14} /> حذف</button>
          <button className="btn" onClick={() => setSelected(null)}>بستن</button>
        </>}>
        {selected && (
          <div className="kv">
            <dt>نمبر حواله</dt><dd dir="ltr">{selected.hawala_num}</dd>
            <dt>تاریخ</dt><dd><DateText value={selected.hawala_date} /></dd>
            <dt>فرستنده</dt><dd>{selected.sender_name}</dd>
            <dt>گیرنده</dt><dd>{selected.reciever_name}</dd>
            <dt>از حساب</dt><dd>{selected.from_account_name}</dd>
            <dt>به حساب</dt><dd>{selected.to_account_name || "—"}</dd>
            <dt>ارز ارسال</dt><dd>{selected.send_ccy} — <span dir="ltr">{fmt(selected.send_amount)}</span></dd>
            <dt>ارز دریافت</dt><dd>{selected.rec_ccy} — <span dir="ltr">{fmt(selected.recieved_amount)}</span></dd>
            <dt>نرخ</dt><dd dir="ltr">{fmt(selected.rate, 4)}</dd>
            <dt>کمیشن</dt><dd dir="ltr">{fmt(selected.credit_commission)}</dd>
            <dt>ولایت</dt><dd>{selected.province || "—"}</dd>
            <dt>شرح</dt><dd style={{ fontWeight: 400 }}>{selected.description || "—"}</dd>
            <dt>وضعیت</dt><dd>{selected.status}</dd>
            <dt>ثبت‌کننده</dt><dd>{selected.user_name || "—"}</dd>
          </div>
        )}
      </Modal>

      <Confirm open={!!deleting} onClose={() => setDeleting(null)} onConfirm={remove}
        text={<>حوالهٔ نمبر <b>{deleting?.hawala_num}</b> و همهٔ قیدهای استیتمنت آن حذف شود؟</>} />
      <Confirm open={!!cancelling} onClose={() => setCancelling(null)} onConfirm={cancel} confirmText="لغو حواله"
        title="لغو حوالهٔ ارسالی"
        text={<>حوالهٔ <b>{cancelling?.hawala_num}</b> لغو شود؟ قیدهای استیتمنت آن برداشته می‌شوند اما سابقهٔ حواله باقی می‌ماند.</>} />
      <HawalaEditModal open={!!editing} kind="sent" row={editing} currencies={currencies} customers={customers}
        company={company} onClose={() => setEditing(null)} onSaved={() => { reload(); refresh(); }} />
    </>
  );
}

export function SentModal({ open, onClose, currencies, customers, company, onSaved }: {
  open: boolean; onClose: () => void; currencies: any[]; customers: any[]; company: any; onSaved: () => void;
}) {
  const customerNames = useMemo(() => new Map((customers || []).map((c: any) => [c.uid, c.name_full])), [customers]);
  const currencyNames = useMemo(() => new Map(currencies.map((c: any) => [c.uid, c.name])), [currencies]);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [queue, setQueue] = useState<any[]>([]);
  const queueTableScope = useRef<HTMLDivElement>(null);
  const queueCols = useColumnVisibility("sent-queue");
  const queueLabels = ["تاریخ", "نمبر حواله", "فرستنده", "گیرنده", "مبلغ ارسالی", "نرخ", "مبلغ دریافتی", "از حساب", "به حساب", "کمیشن برد", "کمیشن رسید", "عملیات"];
  const defaultCcy = preferredCurrency(currencies);
  const blank = () => ({
    date: todaySql(), hawalaType: "sent_hawala_cash", hawalaIsRate: "simple",
    fromAccount: "", toAccount: "", hawalaNum: "", sender: "", receiver: "",
    sendCurrency: defaultCcy, sendAmount: "", recCurrency: defaultCcy, recAmount: "",
    rate: "1", formula: "multiply", commission: "", debitCommission: "",
    creditCommissionCurrency: defaultCcy, debitCommissionCurrency: defaultCcy,
    description: "", province: "",
    senderInfoName: "", senderFather: "", senderMobile: "", senderAddress: "", senderTazkira: "",
    recieverInfoName: "", recieverFather: "", recieverMobile: "", recieverAddress: "", recieverTazkira: "",
  });
  const [f, setF] = useState<any>(blank());
  // نمبر حواله برای هر نمایندگی جداگانه است. این کش نمبر بعدیِ هر نمایندگی
  // را نگه می‌دارد تا با هر ردیف جدید یک شماره جلو برود؛ توکن هم از رقابت
  // درخواست‌های ناهم‌زمان (تغییر سریع نمایندگی) جلوگیری می‌کند.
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
    // فرم باید همیشه تمیز باز شود؛ قبلاً مقدار نمایندگی/نمبر فرم قبلی تا
    // رسیدن درخواست ناهم‌زمان باقی می‌ماند و شمارهٔ نمایندگی قدیمی می‌آمد.
    setF({ ...blank(), hawalaNum: "" });
    const token = ++numberToken.current;
    nextNumber("sent_hawala", "hawala_num").then((n) => {
      if (numberToken.current !== token) return;
      setF((x: any) => (x.toAccount || x.hawalaNum ? x : { ...x, hawalaNum: n }));
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (!f.toAccount) { resetting.current = false; return; }
    if (resetting.current) return;
    const rep = f.toAccount;
    const token = ++numberToken.current;
    const cached = numberCache.current[rep];
    if (cached) {
      setF((x: any) => (x.toAccount === rep ? { ...x, hawalaNum: cached } : x));
      return;
    }
    nextHawalaNumber("sent", rep).then((n) => {
      if (numberToken.current !== token) return;
      numberCache.current[rep] = n;
      setF((x: any) => (x.toAccount === rep ? { ...x, hawalaNum: n } : x));
    });
  }, [open, f.toAccount]);

  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const isExchange = f.hawalaIsRate === "exchange";
  const toReps = useMemo(() => hawalaRepCustomers(customers, f.toAccount), [customers, f.toAccount]);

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
      // در حوالهٔ ساده مبلغ دریافت همان مبلغ ارسال است؛ در تبادله‌ای مستقل می‌ماند.
      return r.hawalaIsRate === "exchange"
        ? { ...r, sendAmount: value }
        : { ...r, sendAmount: value, recAmount: value };
    }));
  }

  function addRow() {
    if (!f.sender || !f.receiver) return toast.push("نام فرستنده و گیرنده ضروری است", "error");
    if (!f.hawalaNum) return toast.push("نمبر حواله ضروری است", "error");
    if (!num(f.sendAmount)) return toast.push("مبلغ ارسالی را وارد کنید", "error");
    if (f.hawalaType === "sent_hawala_account" && !f.fromAccount) return toast.push("حساب مبدأ را انتخاب کنید", "error");
    // اگر کاربر مبلغ تبادله را دستی وارد کرده باشد، همان حفظ می‌شود؛
    // محاسبهٔ خودکار فقط وقتی است که فیلد خالی باشد.
    const manualRec = num(f.recAmount);
    setQueue((q) => [...q, { ...f, recAmount: isExchange ? (manualRec || computedRec) : num(f.sendAmount) }]);
    setF((x: any) => {
      const nextNum = String(Number(x.hawalaNum || 0) + 1);
      if (x.toAccount) numberCache.current[x.toAccount] = nextNum;
      return { ...x, hawalaNum: nextNum, sender: "", receiver: "", sendAmount: "", recAmount: "", commission: "", debitCommission: "", description: "" };
    });
  }

  async function submit() {
    if (!queue.length) return toast.push("حداقل یک حواله را به لیست اضافه کنید", "error");
    const invalid = queue.find((r) => !r.date || !String(r.hawalaNum || "").trim() || !String(r.sender || "").trim() || !String(r.receiver || "").trim() || !num(r.sendAmount));
    if (invalid) return toast.push("تاریخ، نمبر حواله، فرستنده، گیرنده و مبلغ هر ردیف را کامل کنید", "error");
    setBusy(true);
    try {
      const n = await createSentHawala(queue.map((r) => ({
        date: r.date, hawalaType: r.hawalaType, hawalaIsRate: r.hawalaIsRate,
        fromAccount: r.hawalaType === "sent_hawala_cash" ? company.uid : r.fromAccount,
        toAccount: r.toAccount || undefined, hawalaNum: r.hawalaNum, sender: r.sender, receiver: r.receiver,
        sendCurrency: r.sendCurrency, sendAmount: num(r.sendAmount),
        recCurrency: r.hawalaIsRate === "exchange" ? (r.recCurrency || r.sendCurrency) : r.sendCurrency,
        recAmount: r.hawalaIsRate === "exchange" ? num(r.recAmount) : num(r.sendAmount),
        rate: r.hawalaIsRate === "exchange" ? num(r.rate) : 1, formula: r.formula,
        creditCommissionCurrency: r.creditCommissionCurrency || r.sendCurrency, creditCommission: num(r.commission),
        debitCommissionCurrency: r.debitCommissionCurrency || r.sendCurrency, debitCommission: num(r.debitCommission),
        description: r.description, province: r.province,
        senderInfo: { name: r.senderInfoName, fatherName: r.senderFather, mobile: r.senderMobile, address: r.senderAddress, tazkira: r.senderTazkira },
        recieverInfo: { name: r.recieverInfoName, fatherName: r.recieverFather, mobile: r.recieverMobile, address: r.recieverAddress, tazkira: r.recieverTazkira },
      })));
      toast.push(`${n} حوالهٔ ارسالی ثبت شد`);
      setQueue([]);
      onSaved(); onClose();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={onClose} size="lg" title="ورودی حواله های ارسالی"
      footer={<button className="entry-submit" disabled={busy} onClick={submit}>{busy ? <span className="spinner light" /> : "ثبت"}</button>}>
      <div className="entry-modal">
        <div className="entry-grid">
          <Field label="تبادله/ساده؟">
            <select className="select" value={f.hawalaIsRate} onChange={(e) => set("hawalaIsRate", e.target.value)}>
              <option value="simple">ساده</option><option value="exchange">تبادله</option>
            </select>
          </Field>
          <Field label="حسابی/نقده؟">
            <select className="select" value={f.hawalaType} onChange={(e) => set("hawalaType", e.target.value)}>
              <option value="sent_hawala_cash">نقده</option><option value="sent_hawala_account">حسابی</option>
            </select>
          </Field>
          <Field label="ولایت"><input className="input" placeholder="ولایت" value={f.province} onChange={(e) => set("province", e.target.value)} /></Field>
          <Field label="جزئیات"><input className="input" placeholder="جزئیات" value={f.description} onChange={(e) => set("description", e.target.value)} /></Field>
        </div>

        <div className="entry-grid" style={{ marginTop: 10 }}>
          <Field label="تاریخ"><DatePicker className="input ltr" value={f.date} onChange={(e) => set("date", e.target.value)} /></Field>
          <Field label="نمبرحواله"><input className="input ltr" inputMode="numeric" value={f.hawalaNum} onChange={(e) => set("hawalaNum", e.target.value)} /></Field>
          <Field label={<>نام فرستنده <button type="button" className="ms-info-plus" title="Add More information!" onClick={() => setShowInfo((v) => !v)}>+</button></>}><input className="input" value={f.sender} onChange={(e) => set("sender", e.target.value)} /></Field>
          <Field label={<>نام گیرنده <button type="button" className="ms-info-plus" title="Add More information!" onClick={() => setShowInfo((v) => !v)}>+</button></>}><input className="input" value={f.receiver} onChange={(e) => set("receiver", e.target.value)} /></Field>
        </div>

        <div className="entry-grid entry-grid-2" style={{ marginTop: 14 }}>
          <div className="group-box" style={isExchange ? undefined : { gridColumn: "1 / -1" }}>
            <div className="group-box-head">مبلغ گرفته شده از مشتری برای حواله کردن</div>
            <div className="entry-grid entry-grid-2">
              <Field label="از ارسال شده">
                <select className="select" value={f.sendCurrency} onChange={(e) => { set("sendCurrency", e.target.value); if (!isExchange) set("recCurrency", e.target.value); }}>
                  <option value="">--انتخاب--</option>
                  {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
                </select>
              </Field>
              <Field label="مبلغ ارسالی"><input className="input ltr" inputMode="decimal" placeholder="0" value={f.sendAmount} onChange={(e) => set("sendAmount", e.target.value)} /></Field>
            </div>
          </div>
          {isExchange && (
            <div className="group-box">
              <div className="group-box-head">مبلغ تبادله شده برای اجرا نمودن</div>
              <div className="entry-grid entry-grid-2">
                <Field label="ارز تبادله">
                  <select className="select" value={f.recCurrency} onChange={(e) => set("recCurrency", e.target.value)}>
                    {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
                  </select>
                </Field>
                <Field label="مبلغ تبادله شده">
                  <input className="input ltr" inputMode="decimal" placeholder="0" value={f.recAmount || computedRec} onChange={(e) => set("recAmount", e.target.value)} />
                </Field>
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
          <Field label="از کجا">
            {f.hawalaType === "sent_hawala_cash"
              ? <input className="input" readOnly value={company.name} />
              : <CustomerPicker customers={customers} value={f.fromAccount} onChange={(v) => set("fromAccount", v)} allowEmpty={false} />}
          </Field>
          <Field label="به کجا"><CustomerPicker customers={toReps} value={f.toAccount} allowEmpty={false} onChange={(v) => { resetting.current = false; set("toAccount", v); }} /></Field>
        </div>
        <div className="entry-grid entry-grid-2" style={{ marginTop: 8 }}>
          <CustomerBalanceLine label="موجودی حساب مبدأ" customer={f.hawalaType === "sent_hawala_cash" ? company.uid : f.fromAccount} currency={f.sendCurrency} mode="pair" />
          <CustomerBalanceLine label="موجودی حساب مقصد" customer={f.toAccount} currency={isExchange ? f.recCurrency : f.sendCurrency} mode="pair" />
        </div>

        <div className="entry-grid" style={{ marginTop: 10, alignItems: "end" }}>
          <Field label="از کمیشن رسید">
            <select className="select" value={f.creditCommissionCurrency} onChange={(e) => set("creditCommissionCurrency", e.target.value)}>
              <option value="">--انتخاب--</option>
              {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="مبلغ کمیشن رسید"><input className="input ltr" inputMode="decimal" placeholder="0" value={f.commission} onChange={(e) => set("commission", e.target.value)} /></Field>
          <Field label="از کمیشن برد">
            <select className="select" value={f.debitCommissionCurrency} onChange={(e) => set("debitCommissionCurrency", e.target.value)}>
              <option value="">--انتخاب--</option>
              {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="مبلغ کمیشن برد"><input className="input ltr" inputMode="decimal" placeholder="0" value={f.debitCommission} onChange={(e) => set("debitCommission", e.target.value)} /></Field>
        </div>

        {showInfo && <div className="entry-grid entry-grid-2" style={{ marginTop: 12 }}>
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
        </div>}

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
                  <td>{r.hawalaType === "sent_hawala_cash" ? company.name : nameOf(r.fromAccount)}</td>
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
