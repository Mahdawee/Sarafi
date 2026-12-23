import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Pencil, Plus, Trash2, Wallet } from "lucide-react";
import { useApp } from "../state/app";
import { useAsync, useDebounced, useTablePageSize } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { all, scalar } from "../db/database";
import { createExpense, updateExpense } from "../db/accounting";
import { run } from "../db/database";
import { insertRow, nowSql, uid, num } from "../db/util";
import {
  Confirm, DateText, Empty, ErrorBox, Field, Loading, Modal, PageHead, Pagination,
  SearchInput, useToast, CurrencySelect,
  DatePicker,
} from "../components/ui";
import { ColumnHider, ColumnMenu, ExportTools, SortTh, useColumnVisibility, useTableSort } from "../components/DataTools";
import { fmt } from "../lib/format";
import { preferredCurrency } from "../lib/prefs";
import { todaySql } from "../db/util";
import { listOrderBy } from "../lib/listSort";
import { searchSql } from "../lib/search";
import { getSession } from "../state/session";

export default function Expenses() {
  const { currencies, revision, refresh, company } = useApp();
  const toast = useToast();
  const [q, setQ] = usePageMemory("expenses.q", "");
  const dq = useDebounced(q);
  const [from, setFrom] = usePageMemory("expenses.from", "");
  const [to, setTo] = usePageMemory("expenses.to", "");
  const [currency, setCurrency] = usePageMemory("expenses.currency", "");
  const [page, setPage] = usePageMemory("expenses.page", 1);
  const [pageSize, setPageSize] = useTablePageSize();
  const tableScope = useRef<HTMLDivElement>(null);
  const colLabels = ["شماره", "تاریخ", "عنوان", "مبلغ", "شاخه", "تفصیل", "ثبت‌کننده", "عملیات"];
  const cols = useColumnVisibility("expenses");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [catOpen, setCatOpen] = useState(false);
  const [deleting, setDeleting] = useState<any>(null);
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (params.get("tab") === "categories" || params.get("tab") === "accounts") setCatOpen(true);
    const editUid = params.get("edit");
    if (editUid) {
      all<any>(`SELECT * FROM expenses WHERE uid=?`, [editUid]).then((rs) => {
        if (rs[0]) { setEditing(rs[0]); setOpen(true); params.delete("edit"); setParams(params, { replace: true }); }
      });
    }
  }, [params]);

  const tableSort = useTableSort();
  const { data, loading, error, reload } = useAsync(async () => {
    const where = ["1=1"]; const p: any[] = [];
    if (dq) {
      const clause = searchSql([
        "e.uid", "e.expense_title", "e.expense_category", "e.expense_category_name",
        "e.expense_date", "e.sorting_date_time", "e.expense_amount_1", "e.expense_amount_2",
        "e.expense_currency_1", "e.expense_currency_2", "e.expense_currency_name_1",
        "e.expense_currency_name_2", "e.description", "e.paid", "e.user_name",
      ], dq, p);
      if (clause) where.push(clause);
    }
    if (from) { where.push("e.expense_date >= ?"); p.push(from); }
    if (to) { where.push("e.expense_date <= ?"); p.push(to); }
    if (currency) { where.push("(e.expense_currency_1=? OR e.expense_currency_2=?)"); p.push(currency, currency); }
    const w = where.join(" AND ");
    const n = Number(await scalar<number>(`SELECT COUNT(*) FROM expenses e WHERE ${w}`, p) ?? 0);
    const order = listOrderBy(tableSort.sort.key, tableSort.sort.dir, {
      expense_date: "e.expense_date", expense_title: "e.expense_title",
      expense_amount_1: "CAST(e.expense_amount_1 AS REAL)",
      expense_category_name: "e.expense_category_name", description: "e.description", user_name: "e.user_name",
    }, "e.id", "ORDER BY e.expense_date DESC, e.id DESC");
    const rows = await all<any>(
      `SELECT e.*, c.name AS ccy, c.symbol AS sym, c2.name AS ccy2, c2.symbol AS sym2 FROM expenses e LEFT JOIN currencies c ON c.uid=e.expense_currency_1 LEFT JOIN currencies c2 ON c2.uid=e.expense_currency_2
       WHERE ${w} ${order} LIMIT ? OFFSET ?`, [...p, pageSize, (page - 1) * pageSize]);
    return { rows, total: n, pages: Math.max(1, Math.ceil(n / pageSize)) };
  }, [dq, from, to, currency, page, pageSize, revision, tableSort.sort.key, tableSort.sort.dir]);

  async function remove() {
    if (!deleting) return;
    try { await run(`DELETE FROM statement WHERE module_uid=?`, [deleting.uid]); await run(`DELETE FROM expenses WHERE uid=?`, [deleting.uid]); toast.push("مصرف حذف شد"); setDeleting(null); reload(); refresh(); }
    catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  return (
    <>
      <PageHead title="مصارف" desc="هزینه‌های عملیاتی صرافی"
        actions={<><button className="btn" onClick={() => setCatOpen(true)}>شاخه‌های مصارف</button><button className="btn btn-primary" onClick={() => setOpen(true)}><Plus size={16} /> مصرف جدید</button></>} />
      <div className="card">
        <div className="toolbar">
          <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="عنوان، شاخه یا شرح…" style={{ flex: 1, minWidth: 200 }} />
          <DatePicker className="input" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} style={{ width: 135 }} title="از تاریخ" />
          <DatePicker className="input" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} style={{ width: 135 }} title="تا تاریخ" />
          <CurrencySelect value={currency} onChange={(v) => { setCurrency(v); setPage(1); }} currencies={currencies} includeAll />
          <ColumnMenu labels={colLabels} hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset} widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} />
          <ExportTools scopeRef={tableScope} filename="expenses" title="مصارف" />
        </div>
        {error && <ErrorBox error={error} onRetry={reload} />}
        {loading && !data ? <Loading /> : data ? (
          <>
            <div className="table-wrap" ref={tableScope}><ColumnHider scopeRef={tableScope} hidden={cols.hidden} widths={cols.widths} />
              {data.rows.length ? (
                <table className="tbl">
                  <thead>
                    <tr>
                      <th style={{ width: 44 }}>شماره</th>
                      <SortTh label="تاریخ" col="expense_date" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="عنوان" col="expense_title" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="مبلغ" col="expense_amount_1" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} className="ltr" />
                      <SortTh label="شاخه" col="expense_category_name" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="تفصیل" col="description" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <SortTh label="ثبت‌کننده" col="user_name" sort={tableSort.sort} onSort={(c) => { tableSort.toggle(c); setPage(1); }} />
                      <th style={{ width: 70 }}>عملیات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data.rows || []).map((e, i) => (
                      <tr key={e.uid}>
                        <td>{(page - 1) * pageSize + i + 1}</td>
                        <td><DateText value={e.expense_date} /></td>
                        <td style={{ fontWeight: 700, fontSize: 11 }}>{e.expense_title || "—"}</td>
                        <td className="ltr money">
                          {e.expense_type === "exchange_expense" && e.expense_amount_2
                            ? <>{fmt(e.expense_amount_2)} <span style={{ fontSize: 9, color: "var(--muted-2)" }}>{e.ccy2 || e.expense_currency_name_2}</span></>
                            : <>{fmt(e.expense_amount_1)} <span style={{ fontSize: 9, color: "var(--muted-2)" }}>{e.ccy || e.expense_currency_name_1}</span></>}
                        </td>
                        <td><span className="chip amber">{e.expense_category_name || e.expense_category || "—"}</span></td>
                        <td style={{ maxWidth: 260, fontSize: 10.5, color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={e.description || ""}>{e.description || "—"}</td>
                        <td style={{ fontSize: 10.5, color: "var(--muted)" }}>{e.user_name || "—"}</td>
                        <td><div className="tbl-act"><button className="act" title="ویرایش" onClick={() => { setEditing(e); setOpen(true); }}><Pencil /></button><button className="act danger" title="حذف" onClick={() => setDeleting(e)}><Trash2 /></button></div></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <Empty title="مصرفی ثبت نشده" />}
            </div>
            <Pagination page={page} pages={data.pages} total={data.total} onPage={setPage} label="مصرف" pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(1); }} />
          </>
        ) : null}
      </div>

      <ExpenseModal open={open} initial={editing} onClose={() => { setOpen(false); setEditing(null); }} currencies={currencies}
        onSaved={() => { reload(); refresh(); }} />
      <CategoriesModal open={catOpen} onClose={() => setCatOpen(false)} />
      <Confirm open={!!deleting} onClose={() => setDeleting(null)} onConfirm={remove}
        text={<>مصرف «{deleting?.expense_title}» و قید استیتمنت آن حذف شود؟</>} />
    </>
  );
}

export function ExpenseModal({ open, initial, onClose, currencies, onSaved }: any) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [cats, setCats] = useState<string[]>([]);
  const [f, setF] = useState<any>({ date: todaySql(), type: "simple_expense", category: "", currency: preferredCurrency(currencies), amount: "", currency2: "", amount2: "", description: "", recipient: "" });
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));

  useEffect(() => {
    if (!open) return;
    if (initial) {
      setF({
        date: initial.expense_date || todaySql(),
        type: initial.expense_type === "exchange_expense" ? "exchange_expense" : "simple_expense",
        category: initial.expense_category_name || initial.expense_category || "",
        currency: initial.expense_currency_1 || preferredCurrency(currencies),
        amount: initial.expense_amount_1 != null ? String(initial.expense_amount_1) : "",
        currency2: initial.expense_currency_2 || "",
        amount2: initial.expense_amount_2 != null ? String(initial.expense_amount_2) : "",
        description: initial.description || "",
        recipient: initial.expense_title || "",
      });
    } else {
      setF((x: any) => ({ ...x, date: todaySql(), amount: "", description: "", recipient: "" }));
    }
    all<any>(`SELECT name FROM expense_categories ORDER BY id`).then((rs) => {
      const names = rs.map((r) => String(r.name)).filter(Boolean);
      setCats(names);
      if (!initial) setF((x: any) => ({ ...x, category: x.category || names[0] || "متفرقه" }));
    });
  }, [open, initial]);

  async function submit() {
    setBusy(true);
    try {
      const payload = {
        date: f.date, category: f.category, currency: f.currency, amount: num(f.amount),
        description: f.description, recipient: f.recipient, expenseType: f.type,
        account: initial?.account || undefined,
        currency2: f.type === "exchange_expense" ? f.currency2 : undefined,
        amount2: f.type === "exchange_expense" ? num(f.amount2) : undefined,
      };
      if (initial) { await updateExpense(initial.uid, payload); toast.push("مصرف ویرایش شد"); }
      else { await createExpense(payload); toast.push("مصرف ثبت شد"); }
      onSaved(); onClose();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={onClose} title={initial ? "ویرایش مصرف" : "ثبت مصرف"} sub="هزینه از صندوق شرکت"
      footer={<><button className="btn btn-primary" disabled={busy} onClick={submit}>{busy ? <span className="spinner light" /> : <Wallet size={15} />} {initial ? "ذخیره تغییرات" : "ثبت مصرف"}</button><button className="btn" onClick={onClose}>انصراف</button></>}>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="ساده/تبادله؟">
          <select className="select" value={f.type} onChange={(e) => set("type", e.target.value)}>
            <option value="simple_expense">ساده</option><option value="exchange_expense">تبادله</option>
          </select>
        </Field>
        <Field label="تاریخ"><DatePicker className="input" value={f.date} onChange={(e) => set("date", e.target.value)} /></Field>
        <Field label="نام مصرف"><input className="input" value={f.recipient} onChange={(e) => set("recipient", e.target.value)} placeholder="مثلاً کرایهٔ ماه" /></Field>
        <Field label="دسته بندی"><select className="select" value={f.category} onChange={(e) => set("category", e.target.value)}>
          {cats.map((c) => <option key={c} value={c}>{c}</option>)}
        </select></Field>
        <Field label="واحد پول"><select className="select" value={f.currency} onChange={(e) => set("currency", e.target.value)}>
          {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
        </select></Field>
        <Field label="مبلغ" req><input className="input ltr" value={f.amount} onChange={(e) => set("amount", e.target.value)} /></Field>
        {f.type === "exchange_expense" && <>
          <Field label="ارز مبادله ای"><select className="select" value={f.currency2} onChange={(e) => set("currency2", e.target.value)}>
            <option value="">--انتخاب--</option>
            {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
          </select></Field>
          <Field label="مبلغ مبادله"><input className="input ltr" value={f.amount2} onChange={(e) => set("amount2", e.target.value)} /></Field>
        </>}
      </div>
      <Field label="جزئیات"><textarea className="input" value={f.description} onChange={(e) => set("description", e.target.value)} /></Field>
    </Modal>
  );
}

function CategoriesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const [list, setList] = useState<any[]>([]);
  const [name, setName] = useState("");
  const load = () => all<any>(`SELECT * FROM expense_categories ORDER BY id`).then(setList);
  useEffect(() => { if (open) load(); }, [open]);
  async function add() {
    if (!name.trim()) return;
    await insertRow("expense_categories", { uid: uid("EXPCAT"), name: name.trim(), created_at: nowSql(), import_query: "no" });
    setName(""); load(); toast.push("شاخه اضافه شد");
  }
  return (
    <Modal open={open} onClose={onClose} title="شاخه‌های مصارف">
      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="نام شاخهٔ جدید" />
        <button className="btn btn-primary" onClick={add}><Plus size={15} /> افزودن</button>
      </div>
      <div className="table-wrap" style={{ border: "1px solid var(--line)", borderRadius: 10 }}>
        <table className="tbl">
          <thead><tr><th>#</th><th>نام شاخه</th></tr></thead>
          <tbody>{list.map((c) => <tr key={c.id}><td>{c.id}</td><td>{c.name}</td></tr>)}</tbody>
        </table>
      </div>
    </Modal>
  );
}
