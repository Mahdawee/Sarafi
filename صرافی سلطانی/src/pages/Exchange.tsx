import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowDownUp, Calculator, Pencil, Plus, Printer, Trash2, Eye, X } from "lucide-react";
import { useApp, loadCustomersForPicker } from "../state/app";
import { useAsync, useDebounced, useTablePageSize } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { all, scalar } from "../db/database";
import { createExchange, deleteByUid, round2 } from "../db/accounting";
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

function typeLabels(): Record<string, string> {
  return {
    cash_exchange: "نقده", account_exchange: "از حساب", client_to_client: "مشتری به مشتری",
  };
}

export default function Exchange() {
  const TYPE_LABEL = typeLabels();
  const { currencies, revision, refresh, company } = useApp();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = usePageMemory("exchange.q", "");
  const dq = useDebounced(q);
  const [type, setType] = usePageMemory("exchange.type", "");
  const [from, setFrom] = usePageMemory("exchange.from", "");
  const [to, setTo] = usePageMemory("exchange.to", "");
  const [currency, setCurrency] = usePageMemory("exchange.currency", "");
  const [account, setAccount] = usePageMemory("exchange.account", "");
  const [page, setPage] = usePageMemory("exchange.page", 1);
  const [pageSize, setPageSize] = useTablePageSize();
  const [open, setOpen] = useState(params.get("new") === "1");
  const [selected, setSelected] = useState<any>(null);
  const [deleting, setDeleting] = useState<any>(null);
  const [editing, setEditing] = useState<any>(null);
  const [customers, setCustomers] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const tableScope = useRef<HTMLDivElement>(null);
  const colLabels = ["شماره", "تاریخ", "نوعیت", "نرخ", "حساب خرید", "مبلغ خرید", "حساب فروش", "مبلغ فروش", "نرخ پیش‌فرض", "سود / نقص", "سند", "تفصیل", "به ذریعه", "عملیات"];
  const cols = useColumnVisibility("exchange");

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
        "e.uid", "e.description", "e.exchange_date", "e.sorting_date_time", "e.exchange_type",
        "e.purchase_currency", "e.purchase_currency_name", "e.purchase_currency_symbol",
        "e.purchase_amount", "e.purchase_account", "e.purchase_account_name",
        "e.sale_currency", "e.sale_currency_name", "e.sale_currency_symbol",
        "e.sale_amount", "e.sale_account", "e.sale_account_name", "e.rate",
        "e.rate_field_default", "e.sale_amount_default", "e.profit_loss", "e.profit_status",
        "e.journal_account", "e.cash_account_name", "e.user_name",
      ], dq, p);
      if (clause) where.push(clause);
    }
    if (type) { where.push("e.exchange_type=?"); p.push(type); }
    if (currency) { where.push("(e.purchase_currency=? OR e.sale_currency=?)"); p.push(currency, currency); }
    if (account) { where.push("(e.purchase_account=? OR e.sale_account=?)"); p.push(account, account); }
    if (from) { where.push("e.exchange_date >= ?"); p.push(from); }
    if (to) { where.push("e.exchange_date <= ?"); p.push(to); }
    const w = where.join(" AND ");
    const n = Number(await scalar<number>(`SELECT COUNT(*) FROM exchange e WHERE ${w}`, p) ?? 0);
    setTotal(n);
    const order = listOrderBy(tableSort.sort.key, tableSort.sort.dir, {
      exchange_date: "e.exchange_date", exchange_type: "e.exchange_type",
      rate: "CAST(e.rate AS REAL)", purchase_account_name: "e.purchase_account_name",
      purchase_amount: "CAST(e.purchase_amount AS REAL)", sale_account_name: "e.sale_account_name",
      sale_amount: "CAST(e.sale_amount AS REAL)", rate_field_default: "CAST(e.rate_field_default AS REAL)",
      profit_loss: "CAST(e.profit_loss AS REAL)", description: "e.description", user_name: "e.user_name",
    }, "e.id", "ORDER BY e.exchange_date DESC, e.id DESC");
    const rows = await all<any>(
      `SELECT e.*, pc.name AS p_ccy, sc.name AS s_ccy
       FROM exchange e LEFT JOIN currencies pc ON pc.uid=e.purchase_currency LEFT JOIN currencies sc ON sc.uid=e.sale_currency
       WHERE ${w} ${order} LIMIT ? OFFSET ?`,
      [...p, pageSize, (page - 1) * pageSize]
    );
    return { rows, pages: Math.max(1, Math.ceil(n / pageSize)), total: n };
  }, [dq, type, from, to, currency, account, page, pageSize, revision, tableSort.sort.key, tableSort.sort.dir]);
  useEffect(() => {
    const editUid = params.get("edit");
    if (!editUid) return;
    all<any>(`SELECT * FROM exchange WHERE uid=?`, [editUid]).then((rs) => {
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
    try { await deleteByUid("Exchange", deleting.uid); toast.push("تبادله حذف شد"); setDeleting(null); reload(); refresh(); }
    catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  return (
    <>
      <PageHead title="تبادله اسعار" desc="خرید و فروش اسعار — نقدی، از حساب یا مشتری به مشتری"
        actions={<><button className="btn" onClick={() => printPage()}><Printer size={15} /> چاپ</button><button className="btn btn-primary" onClick={() => setOpen(true)}><Plus size={16} /> تبادلهٔ جدید</button></>} />
      <div className="card">
        <div className="toolbar">
          <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="جستجو در شرح یا حساب‌ها…" style={{ flex: 1, minWidth: 200 }} />
          <div style={{ width: 160 }}><SearchSelect value={type} onChange={(v) => { setType(v); setPage(1); }} allowEmpty emptyLabel="همه انواع"
            options={[{ value: "cash_exchange", label: "نقده" }, { value: "account_exchange", label: "از حساب" }, { value: "client_to_client", label: "مشتری به مشتری" }]} /></div>
          <DatePicker className="input" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} style={{ width: 135 }} />
          <DatePicker className="input" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} style={{ width: 135 }} title="تا تاریخ" />
          <div style={{ width: 150 }}><CurrencySelect value={currency} onChange={(v) => { setCurrency(v); setPage(1); }} currencies={currencies} includeAll /></div>
          <div style={{ width: 190 }}><SearchSelect value={account} onChange={(v) => { setAccount(v); setPage(1); }} allowEmpty emptyLabel="همه حساب‌ها"
            options={accountOptions} /></div>
          <ColumnMenu labels={colLabels} hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset} widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} />
          <ExportTools showPrint={false} scopeRef={tableScope} filename="exchange" title="تبادله ارز" />
          {(q || type || from || to || currency || account) && <button className="btn btn-sm btn-ghost" onClick={() => { setQ(""); setType(""); setFrom(""); setTo(""); setCurrency(""); setAccount(""); setPage(1); }}><X size={13} /> پاک کردن</button>}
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
                      <SortTh label="تاریخ" col="exchange_date" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="نوعیت" col="exchange_type" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="نرخ" col="rate" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} className="ltr" />
                      <SortTh label="حساب خرید" col="purchase_account_name" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="مبلغ خرید" col="purchase_amount" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} className="ltr" />
                      <SortTh label="حساب فروش" col="sale_account_name" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="مبلغ فروش" col="sale_amount" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} className="ltr" />
                      <SortTh label="نرخ پیش‌فرض" col="rate_field_default" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} className="ltr" />
                      <SortTh label="سود / نقص" col="profit_loss" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} className="ltr" />
                      <th>سند</th>
                      <SortTh label="تفصیل" col="description" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="به ذریعه" col="user_name" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <th style={{ width: 100 }}>عملیات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data.rows || []).map((e, i) => (
                      <tr key={e.uid}>
                        <td>{(page - 1) * pageSize + i + 1}</td>
                        <td><DateText value={e.exchange_date} /></td>
                        <td><span className="chip blue">{TYPE_LABEL[e.exchange_type] || e.exchange_type}</span></td>
                        <td className="ltr">{fmt(e.rate, 4)}</td>
                        <td style={{ fontSize: 10.5 }}>{e.purchase_account_name || "—"}</td>
                        <td className="ltr money">{fmt(e.purchase_amount)} <span style={{ fontSize: 9, color: "var(--muted-2)" }}>{e.p_ccy}</span></td>
                        <td style={{ fontSize: 10.5 }}>{e.sale_account_name || "—"}</td>
                        <td className="ltr money">{fmt(e.sale_amount)} <span style={{ fontSize: 9, color: "var(--muted-2)" }}>{e.s_ccy}</span></td>
                        <td className="ltr">{e.rate_field_default ? fmt(e.rate_field_default, 4) : (e.sale_amount_default ? fmt(e.sale_amount_default, 4) : "—")}</td>
                        <td className="ltr" style={{ color: e.profit_status === "loss" ? "#f64e60" : "#0e9f98" }}>
                          {e.profit_loss ? `${e.profit_status === "loss" ? "−" : "+"}${fmt(Math.abs(Number(e.profit_loss)))}` : "—"}
                        </td>
                        <td>{e.exchange_doc ? <span className="chip blue">دارد</span> : "—"}</td>
                        <td style={{ maxWidth: 220, fontSize: 10.5, color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={e.description || ""}>{e.description || "—"}</td>
                        <td style={{ fontSize: 10.5, color: "var(--muted)" }}>{e.user_name || "—"}</td>
                        <td>
                          <div className="tbl-act">
                            <button className="act" title="مشاهده" onClick={() => setSelected(e)}><Eye /></button>
                            <button className="act act-view" title="ویرایش" onClick={() => setEditing(e)}><Pencil /></button>
                            <button className="act danger" title="حذف" onClick={() => setDeleting(e)}><Trash2 /></button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <Empty title="تبادله‌ای ثبت نشده" desc="اولین تبادله را ثبت کنید" />}
            </div>
            <Pagination page={page} pages={data.pages} total={data.total} onPage={setPage} label="تبادله" pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(1); }} />
          </>
        ) : null}
      </div>

      <ExchangeModal open={open} onClose={() => setOpen(false)} currencies={currencies} customers={customers}
        company={company} onSaved={() => { reload(); refresh(); }} />
      <ExchangeModal open={!!editing} initial={editing} onClose={() => setEditing(null)} currencies={currencies} customers={customers}
        company={company} onSaved={() => { reload(); refresh(); }} />

      <Modal open={!!selected} onClose={() => setSelected(null)} title="جزئیات تبادله"
        footer={<><button className="btn btn-danger" onClick={() => { setDeleting(selected); setSelected(null); }}><Trash2 size={14} /> حذف</button><button className="btn" onClick={() => setSelected(null)}>بستن</button></>}>
        {selected && (
          <div className="kv">
            <dt>تاریخ</dt><dd><DateText value={selected.exchange_date} /></dd>
            <dt>نوعیت</dt><dd>{TYPE_LABEL[selected.exchange_type]}</dd>
            <dt>خرید</dt><dd>{selected.p_ccy} — <span dir="ltr">{fmt(selected.purchase_amount)}</span></dd>
            <dt>فروش</dt><dd>{selected.s_ccy} — <span dir="ltr">{fmt(selected.sale_amount)}</span></dd>
            <dt>نرخ</dt><dd dir="ltr">{fmt(selected.rate, 4)}</dd>
            <dt>حساب خرید</dt><dd>{selected.purchase_account_name}</dd>
            <dt>حساب فروش</dt><dd>{selected.sale_account_name}</dd>
            <dt>شرح</dt><dd style={{ fontWeight: 400 }}>{selected.description || "—"}</dd>
            <dt>ثبت‌کننده</dt><dd>{selected.user_name || "—"}</dd>
          </div>
        )}
      </Modal>

      <Confirm open={!!deleting} onClose={() => setDeleting(null)} onConfirm={remove}
        text="این تبادله و قیدهای حساب مرتبط با آن حذف شوند؟" />
    </>
  );
}

export function ExchangeModal({ open, onClose, currencies, customers, company, onSaved, initial }: {
  open: boolean; onClose: () => void; currencies: any[]; customers: any[]; company: any; onSaved: () => void; initial?: any;
}) {
  const isEdit = !!initial;
  const customerNames = useMemo(() => new Map((customers || []).map((c: any) => [c.uid, c.name_full])), [customers]);
  const TYPE_LABEL = typeLabels();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [showCustomerInfo, setShowCustomerInfo] = useState(false);
  const [info, setInfo] = useState({ name: "", father: "", phone: "", address: "", tazkira: "", source: "", goal: "" });
  const [fileName, setFileName] = useState("");
  const [f, setF] = useState<any>({
    date: todaySql(), exchangeType: "account_exchange", salePurchase: "purchase",
    purchaseAccount: "", saleAccount: "",
    purchaseCurrency: preferredCurrency(currencies),
    saleCurrency: currencies.find((c) => c.is_afghani)?.uid || currencies[1]?.uid || "",
    purchaseAmount: "", saleAmount: "", rate: "", description: "", formula: "multiply", profitLoss: "",
  });
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));

  useEffect(() => {
    if (!open) return;
    if (initial) {
      const lost = Number(initial.profit_loss || 0);
      setF({
        date: initial.exchange_date || todaySql(),
        exchangeType: initial.exchange_type || "account_exchange",
        salePurchase: initial.sale_purchase_ex || "purchase",
        purchaseAccount: initial.purchase_account || company.uid,
        saleAccount: initial.sale_account || company.uid,
        purchaseCurrency: initial.purchase_currency || preferredCurrency(currencies),
        saleCurrency: initial.sale_currency || currencies.find((c) => c.is_afghani)?.uid || currencies[1]?.uid || "",
        purchaseAmount: initial.purchase_amount ?? "",
        saleAmount: initial.sale_amount ?? "",
        rate: initial.rate ?? "",
        description: initial.description || "",
        formula: initial.exchange_calculation_type === "divide" ? "divide" : "multiply",
        profitLoss: initial.profit_status === "loss" && lost ? -lost : lost || "",
      });
      const customerInfo = {
        name: initial.customer_info_name || "",
        father: initial.customer_info_father_name || "",
        phone: initial.customer_info_mobile || "",
        address: initial.customer_info_address || "",
        tazkira: initial.customer_info_tazkira || "",
        source: initial.source_of_income || "",
        goal: initial.goal_of_exchange || "",
      };
      setInfo(customerInfo);
      setShowCustomerInfo(Object.values(customerInfo).some(Boolean));
      setFileName(initial.exchange_doc || "");
      return;
    }
    setF((x: any) => ({
      ...x, date: todaySql(), purchaseAmount: "", saleAmount: "", rate: "", description: "", profitLoss: "",
      purchaseAccount: company.uid, saleAccount: company.uid,
    }));
    setInfo({ name: "", father: "", phone: "", address: "", tazkira: "", source: "", goal: "" });
    setShowCustomerInfo(false); setFileName("");
  }, [open, company.uid, initial]);

  const computed = useMemo(() => {
    const r = num(f.rate);
    const pa = num(f.purchaseAmount);
    const sa = num(f.saleAmount);
    if (!r) return 0;
    if (pa > 0) return round2(f.formula === "multiply" ? pa * r : pa / r);
    if (sa > 0) return round2(f.formula === "multiply" ? sa / r : sa * r);
    return 0;
  }, [f]);

  const nameOf = (uid: string) => customerNames.get(uid) || company.name;
  // مطابق Mastersoft: در تبادلهٔ از حساب، فقط یک طرف (خرید یا فروش) حساب مشتری
  // است و طرف دیگر حساب شرکت؛ در تبادلهٔ نقدی هر دو طرف شرکت هستند.
  const purchaseLocked = f.exchangeType === "cash_exchange"
    || (f.exchangeType === "account_exchange" && f.salePurchase === "purchase");
  const saleLocked = f.exchangeType === "cash_exchange"
    || (f.exchangeType === "account_exchange" && f.salePurchase === "sale");

  async function submit() {
    setBusy(true);
    try {
      const isCash = f.exchangeType === "cash_exchange";
      const pa = num(f.purchaseAmount), sa = num(f.saleAmount);
      const n = await createExchange([{
        date: f.date, exchangeType: f.exchangeType, salePurchase: f.salePurchase,
        purchaseCurrency: f.purchaseCurrency, saleCurrency: f.saleCurrency,
        purchaseAmount: pa,
        saleAmount: sa || computed,
        rate: num(f.rate) || (pa && sa ? (f.formula === "divide" ? pa / sa : sa / pa) : 0),
        formula: f.formula,
        calculationInput: pa ? "purchase_amount" : "sale_amount",
        purchaseAccount: isCash ? company.uid : f.purchaseAccount,
        saleAccount: isCash ? company.uid : f.saleAccount,
        description: f.description,
        profitLoss: num(f.profitLoss) || 0,
        profitStatus: num(f.profitLoss) > 0 ? "profit" : num(f.profitLoss) < 0 ? "loss" : "neutral",
        customerInfo: Object.values(info).some(Boolean) ? info : undefined,
        doc: fileName || undefined,
      }]);
      if (isEdit) await deleteByUid("Exchange", initial.uid);
      toast.push(isEdit ? "تبادله ویرایش شد" : `${n} تبادله ثبت شد`);
      onSaved(); onClose();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={onClose} size="lg" title={isEdit ? "ویرایش تبادله" : "ورودی تبادل"}
      footer={
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-start" }}>
          <button className="btn btn-danger" onClick={onClose}>لغو</button>
          <button className="btn btn-gold" disabled={busy} onClick={submit}>{busy ? <span className="spinner light" /> : isEdit ? "ذخیره تغییرات" : "ثبت"}</button>
        </div>
      }>
      <div className="entry-modal">
        <div className="entry-grid entry-grid-2" style={{ marginBottom: 10, borderBottom: "1px solid lightgray", paddingBottom: 6 }}>
          <CustomerBalanceLine label="بیلانس حساب خرید — ارز خرید" customer={f.purchaseAccount} currency={f.purchaseCurrency} />
          <CustomerBalanceLine label="بیلانس حساب خرید — ارز فروش" customer={f.purchaseAccount} currency={f.saleCurrency} />
          <CustomerBalanceLine label="بیلانس حساب فروش — ارز خرید" customer={f.saleAccount} currency={f.purchaseCurrency} />
          <CustomerBalanceLine label="بیلانس حساب فروش — ارز فروش" customer={f.saleAccount} currency={f.saleCurrency} />
        </div>

        {showCustomerInfo && (
          <div className="entry-grid entry-grid-3" style={{ marginBottom: 8 }}>
            <Field label="نام"><input className="input" value={info.name} onChange={(e) => setInfo({ ...info, name: e.target.value })} /></Field>
            <Field label="نام پدر"><input className="input" value={info.father} onChange={(e) => setInfo({ ...info, father: e.target.value })} /></Field>
            <Field label="موبایل"><input className="input ltr" value={info.phone} onChange={(e) => setInfo({ ...info, phone: e.target.value })} /></Field>
            <Field label="ادرس"><input className="input" value={info.address} onChange={(e) => setInfo({ ...info, address: e.target.value })} /></Field>
            <Field label="تذکره"><input className="input" value={info.tazkira} onChange={(e) => setInfo({ ...info, tazkira: e.target.value })} /></Field>
            <Field label="منبع عاید"><input className="input" value={info.source} onChange={(e) => setInfo({ ...info, source: e.target.value })} /></Field>
            <Field label="هدف تبادله"><input className="input" value={info.goal} onChange={(e) => setInfo({ ...info, goal: e.target.value })} /></Field>
          </div>
        )}

        <div className="entry-grid entry-grid-3">
          <Field label="حساب/نقد؟">
            <select className="select" value={f.exchangeType} onChange={(e) => {
              const t = e.target.value; set("exchangeType", t);
              if (t === "cash_exchange") { set("purchaseAccount", company.uid); set("saleAccount", company.uid); }
              else if (t === "account_exchange") {
                if (f.salePurchase === "purchase") set("purchaseAccount", company.uid);
                else set("saleAccount", company.uid);
              }
            }}>
              <option value="account_exchange">تبادله ازحساب</option>
              <option value="cash_exchange">نقده</option>
              <option value="client_to_client">Client To Client</option>
            </select>
          </Field>
          <Field label="نوعیت معامله">
            <select className="select" value={f.salePurchase} onChange={(e) => {
              const v = e.target.value;
              set("salePurchase", v);
              if (f.exchangeType === "account_exchange") {
                if (v === "purchase") set("purchaseAccount", company.uid);
                else set("saleAccount", company.uid);
              }
            }}>
              <option value="purchase">خرید</option><option value="sale">فروش</option>
            </select>
          </Field>
          <Field label="تاریخ"><DatePicker className="input ltr" value={f.date} onChange={(e) => set("date", e.target.value)} /></Field>
        </div>

        <div className="entry-grid entry-grid-3" style={{ marginTop: 8 }}>
          <Field label="خرید ارز">
            <select className="select" value={f.purchaseCurrency} onChange={(e) => set("purchaseCurrency", e.target.value)}>
              {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="نرخ"><input className="input ltr" inputMode="decimal" value={f.rate} onChange={(e) => set("rate", e.target.value)} placeholder="0.00" /></Field>
          <Field label="ارز فروش">
            <select className="select" value={f.saleCurrency} onChange={(e) => set("saleCurrency", e.target.value)}>
              {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
            </select>
          </Field>
        </div>

        <div className="entry-grid entry-grid-3" style={{ marginTop: 8 }}>
          <Field label="مبلغ خرید"><input className="input ltr" inputMode="decimal" value={f.purchaseAmount} onChange={(e) => set("purchaseAmount", e.target.value)} placeholder="0" /></Field>
          <Field label="فارمول">
            <select className="select" value={f.formula} onChange={(e) => set("formula", e.target.value)}>
              <option value="multiply">ضرب</option><option value="divide">تقسیم</option>
            </select>
          </Field>
          <Field label="مبلغ فروش"><input className="input ltr" inputMode="decimal" value={f.saleAmount} onChange={(e) => set("saleAmount", e.target.value)} placeholder={computed ? String(computed) : "0"} /></Field>
        </div>

        <div className="entry-grid entry-grid-3" style={{ marginTop: 8 }}>
          <Field label="خرید حساب">
            {purchaseLocked
              ? <input className="input" readOnly value={nameOf(company.uid)} />
              : <CustomerPicker customers={customers} value={f.purchaseAccount} onChange={(v) => set("purchaseAccount", v)} />}
          </Field>
          {/* سود/ضرر تبادلهٔ نقدی هم باید ثبت شود؛ قبلاً فیلد پنهان می‌شد و مفاد از گزارش می‌افتاد. */}
          <Field label="Profit Loss"><input className="input ltr" inputMode="decimal" value={f.profitLoss} onChange={(e) => set("profitLoss", e.target.value)} placeholder="0.00" /></Field>
          <Field label="فروش حساب">
            {saleLocked
              ? <input className="input" readOnly value={nameOf(company.uid)} />
              : <CustomerPicker customers={customers} value={f.saleAccount} onChange={(v) => set("saleAccount", v)} />}
          </Field>
        </div>

        <div className="entry-grid entry-grid-2" style={{ marginTop: 8 }}>
          <Field label="جزئیات"><textarea className="input" rows={2} placeholder="جزئیات" value={f.description} onChange={(e) => set("description", e.target.value)} /></Field>
          <Field label="سند">
            <label className="input" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", cursor: "pointer", textAlign: "right" }}>
              <span style={{ color: fileName ? "#222" : "#8b9aa1", fontSize: 11 }}>{fileName || "No file chosen"}</span>
              <span className="btn btn-sm" style={{ height: 24 }}>Choose File</span>
              <input type="file" style={{ display: "none" }} onChange={(e) => setFileName(e.target.files?.[0]?.name || "")} />
            </label>
          </Field>
        </div>

        <div className="alert-light-warning" style={{ marginTop: 10, padding: "10px 12px", background: "var(--amber-soft)", color: "var(--amber)", display: "flex", alignItems: "center", gap: 8 }}>
          <AlertTriangle size={18} />
          <span style={{ fontSize: 13 }}>لطفا معلومات مشتری را درج کنین! برای درج کردن معلومات مشتری تکمه بالا ( درج معلومات مشتری ) را فشار بدهین!</span>
          <button type="button" className="customer-add-card pink" style={{ marginRight: "auto" }} onClick={() => setShowCustomerInfo((v) => !v)}>
            <span className="plus">+</span> درج معلومات مشتری
          </button>
        </div>
      </div>
    </Modal>
  );
}
