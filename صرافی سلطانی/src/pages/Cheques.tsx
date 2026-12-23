import { useEffect, useRef, useState } from "react";
import { Check, CreditCard, Pencil, Plus, Trash2, X } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { useApp, loadCustomersForPicker } from "../state/app";
import { useAsync, useDebounced, useTablePageSize } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { all, scalar } from "../db/database";
import { createCheque, deleteByUid, setChequeStatus, updateCheque } from "../db/accounting";
import {
  Confirm, CustomerPicker, DateText, Empty, ErrorBox, Field, Loading, Modal, PageHead,
  Pagination, SearchInput, useToast,
  DatePicker,
} from "../components/ui";
import { ColumnHider, ColumnMenu, ExportTools, SortTh, useColumnVisibility, useTableSort } from "../components/DataTools";
import { fmt, num } from "../lib/format";
import { preferredCurrency } from "../lib/prefs";
import { todaySql } from "../db/util";
import { listOrderBy } from "../lib/listSort";
import { searchSql } from "../lib/search";

export default function Cheques() {
  const { currencies, revision, refresh } = useApp();
  const toast = useToast();
  const [q, setQ] = usePageMemory("cheques.q", "");
  const dq = useDebounced(q);
  const [status, setStatus] = usePageMemory("cheques.status", "");
  const [from, setFrom] = usePageMemory("cheques.from", "");
  const [to, setTo] = usePageMemory("cheques.to", "");
  const [page, setPage] = usePageMemory("cheques.page", 1);
  const [pageSize, setPageSize] = useTablePageSize();
  const tableScope = useRef<HTMLDivElement>(null);
  const colLabels = ["شماره", "تاریخ", "مبلغ", "حساب", "نمبر چک", "تفصیل", "تصویر چک", "وضعیت", "ثبت‌کننده", "عملیات"];
  const cols = useColumnVisibility("cheques");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [params, setParams] = useSearchParams();
  const [deleting, setDeleting] = useState<any>(null);
  const [customers, setCustomers] = useState<any[]>([]);

  useEffect(() => { loadCustomersForPicker().then(setCustomers); }, [revision]);
  useEffect(() => {
    const editUid = params.get("edit");
    if (editUid) {
      all<any>(`SELECT * FROM cheques WHERE uid=?`, [editUid]).then((rs) => {
        if (rs[0]) { setEditing(rs[0]); setOpen(true); params.delete("edit"); setParams(params, { replace: true }); }
      });
    }
  }, [params]);
  const tableSort = useTableSort();
  const { data, loading, error, reload } = useAsync(async () => {
    const where = ["1=1"];
    const p: any[] = [];
    if (dq) {
      const clause = searchSql([
        "ch.uid", "ch.cheque_num", "ch.cheque_date", "ch.sorting_date_time", "ch.cheque_amount",
        "ch.cheque_currency", "ch.currency_symbol", "ch.currency_name", "ch.cheque_account",
        "ch.account_name", "ch.description", "ch.status", "ch.user_name",
      ], dq, p);
      if (clause) where.push(clause);
    }
    if (status) { where.push("ch.status=?"); p.push(status); }
    if (from) { where.push("ch.cheque_date >= ?"); p.push(from); }
    if (to) { where.push("ch.cheque_date <= ?"); p.push(to); }
    const w = where.join(" AND ");
    const n = Number(await scalar<number>(`SELECT COUNT(*) FROM cheques ch WHERE ${w}`, p) ?? 0);
    const order = listOrderBy(tableSort.sort.key, tableSort.sort.dir, {
      cheque_date: "ch.cheque_date", cheque_amount: "CAST(ch.cheque_amount AS REAL)",
      account_name: "ch.account_name", cheque_num: "ch.cheque_num",
      description: "ch.description", status: "ch.status", user_name: "ch.user_name",
    }, "ch.id", "ORDER BY ch.cheque_date DESC, ch.id DESC");
    const rows = await all<any>(`SELECT ch.*, c.name AS ccy FROM cheques ch LEFT JOIN currencies c ON c.uid=ch.cheque_currency WHERE ${w} ${order} LIMIT ? OFFSET ?`, [...p, pageSize, (page - 1) * pageSize]);
    return { rows, total: n, pages: Math.max(1, Math.ceil(n / pageSize)) };
  }, [dq, status, from, to, page, pageSize, revision, tableSort.sort.key, tableSort.sort.dir]);

  async function remove() {
    if (!deleting) return;
    try { await deleteByUid("Cheque", deleting.uid); toast.push("چک حذف شد"); setDeleting(null); reload(); refresh(); }
    catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }
  async function change(row: any, st: any) {
    try { await setChequeStatus(row.uid, st); toast.push("وضعیت چک به‌روز شد"); reload(); refresh(); }
    catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  return (
    <>
      <PageHead title="چک‌ها" desc="ثبت و پیگیری چک‌های دریافتنی و پرداختنی"
        actions={<button className="btn btn-primary" onClick={() => setOpen(true)}><Plus size={16} /> چک جدید</button>} />
      <div className="card">
        <div className="toolbar">
          <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="نمبر چک، حساب یا شرح…" style={{ flex: 1, minWidth: 200 }} />
          <select className="select" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} style={{ width: 130 }}>
            <option value="">همه وضعیت‌ها</option><option value="pending">در جریان</option><option value="passed">پاس‌شده</option><option value="cancelled">برگشتی</option>
          </select>
          <DatePicker className="input" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} style={{ width: 135 }} title="از تاریخ" />
          <DatePicker className="input" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} style={{ width: 135 }} title="تا تاریخ" />
          <ColumnMenu labels={colLabels} hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset} widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} />
          <ExportTools scopeRef={tableScope} filename="cheques" title="چک‌ها" />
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
                      <SortTh label="تاریخ" col="cheque_date" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="مبلغ" col="cheque_amount" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} className="ltr" />
                      <SortTh label="حساب" col="account_name" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="نمبر چک" col="cheque_num" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="تفصیل" col="description" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <th>تصویر چک</th>
                      <SortTh label="وضعیت" col="status" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="ثبت‌کننده" col="user_name" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <th style={{ width: 132 }}>عملیات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data.rows || []).map((ch, i) => (
                      <tr key={ch.uid}>
                        <td>{(page - 1) * pageSize + i + 1}</td>
                        <td><DateText value={ch.cheque_date} /></td>
                        <td className="ltr money">{fmt(ch.cheque_amount)} <span style={{ fontSize: 9, color: "var(--muted-2)" }}>{ch.ccy || ch.currency_name}</span></td>
                        <td style={{ fontSize: 10.5 }}>{ch.account_name}</td>
                        <td><span className="chip gray" dir="ltr">{ch.cheque_num}</span></td>
                        <td style={{ maxWidth: 240, fontSize: 10.5, color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={ch.description || ""}>{ch.description || "—"}</td>
                        <td>{ch.cheque_img ? <span className="chip blue">دارد</span> : "—"}</td>
                        <td>{ch.status === "passed" ? <span className="chip green">پاس‌شده</span> : ch.status === "cancelled" ? <span className="chip red">برگشتی</span> : <span className="chip amber">در جریان</span>}</td>
                        <td style={{ fontSize: 10.5, color: "var(--muted)" }}>{ch.user_name || "—"}</td>
                        <td>
                          <div className="tbl-act">
                            {ch.status !== "passed" && <button className="act" title="پاس شد" onClick={() => change(ch, "passed")}><Check /></button>}
                            {ch.status === "pending" && <button className="act" title="برگشت" onClick={() => change(ch, "cancelled")}><X /></button>}
                            <button className="act" title="ویرایش" onClick={() => { setEditing(ch); setOpen(true); }}><Pencil /></button>
                            <button className="act danger" title="حذف" onClick={() => setDeleting(ch)}><Trash2 /></button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <Empty title="چکی ثبت نشده" />}
            </div>
            <Pagination page={page} pages={data.pages} total={data.total} onPage={setPage} label="چک" pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(1); }} />
          </>
        ) : null}
      </div>

      <ChequeModal open={open} initial={editing} onClose={() => { setOpen(false); setEditing(null); }} currencies={currencies} customers={customers}
        onSaved={() => { reload(); refresh(); }} />
      <Confirm open={!!deleting} onClose={() => setDeleting(null)} onConfirm={remove}
        text={<>چک <b>{deleting?.cheque_num}</b> حذف شود؟</>} />
    </>
  );
}

export function ChequeModal({ open, initial, onClose, currencies, customers, onSaved }: any) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState<any>({ date: todaySql(), num: "", account: "", currency: preferredCurrency(currencies), amount: "", description: "", status: "pending", img: "", });
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  useEffect(() => {
    if (!open) return;
    if (initial) {
      setF({
        date: initial.cheque_date || todaySql(),
        num: initial.cheque_num || "",
        account: initial.cheque_account || "",
        currency: initial.cheque_currency || preferredCurrency(currencies),
        amount: initial.cheque_amount != null ? String(initial.cheque_amount) : "",
        description: initial.description || "",
        status: initial.status || "pending",
        img: initial.cheque_img || "",
      });
    } else {
      setF((x: any) => ({ ...x, date: todaySql(), num: "", account: "", amount: "", description: "", img: "" }));
    }
  }, [open, initial]);

  async function submit() {
    if (!f.account || !f.amount) { toast.push("حساب و مبلغ ضروری است", "error"); return; }
    setBusy(true);
    try {
      const payload = { date: f.date, num: f.num, account: f.account, currency: f.currency, amount: num(f.amount), description: f.description, status: f.status, img: f.img };
      if (initial) { await updateCheque(initial.uid, payload); toast.push("چک ویرایش شد"); }
      else { await createCheque(payload); toast.push("چک ثبت شد"); }
      onSaved(); onClose();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={onClose} title={initial ? "ویرایش چک" : "ثبت چک"} sub="چک دریافتنی/پرداختنی"
      footer={<><button className="btn btn-primary" disabled={busy} onClick={submit}>{busy ? <span className="spinner light" /> : <CreditCard size={15} />} {initial ? "ذخیره تغییرات" : "ثبت چک"}</button><button className="btn" onClick={onClose}>انصراف</button></>}>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="تاریخ"><DatePicker className="input" value={f.date} onChange={(e) => set("date", e.target.value)} /></Field>
        <Field label="بررسی #"><input className="input ltr" value={f.num} onChange={(e) => set("num", e.target.value)} /></Field>
        <Field label="وضعیت"><select className="select" value={f.status} onChange={(e) => set("status", e.target.value)}>
          <option value="pending">در جریان</option><option value="passed">پاس‌شده</option>
        </select></Field>
      </div>
      <Field label="حساب" req style={{ marginBottom: 12 }}><CustomerPicker customers={customers} value={f.account} onChange={(v) => set("account", v)} allowEmpty={false} /></Field>
      <div className="grid grid-2" style={{ marginBottom: 12 }}>
        <Field label="واحد پول"><select className="select" value={f.currency} onChange={(e) => set("currency", e.target.value)}>
          {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
        </select></Field>
        <Field label="مبلغ" req><input className="input ltr" value={f.amount} onChange={(e) => set("amount", e.target.value)} /></Field>
      </div>
      <Field label="جزئیات"><textarea className="input" value={f.description} onChange={(e) => set("description", e.target.value)} /></Field>
      <Field label="کپی اسکن شده" style={{ marginTop: 10 }}>
        <label className="ms-file">
          <span>{f.img || "No file chosen"}</span>
          <input type="file" onChange={(e) => set("img", e.target.files?.[0]?.name || "")} />
        </label>
      </Field>
    </Modal>
  );
}
