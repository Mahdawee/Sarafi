import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowLeftRight, Check, Pencil, Plus, RotateCcw, Trash2, X, XCircle } from "lucide-react";
import { useApp, loadCustomersForPicker } from "../state/app";
import { useAsync, useDebounced } from "../lib/hooks";
import { all, scalar } from "../db/database";
import { createTransactions, deleteByUid, nextNumber, setTransactionStatus } from "../db/accounting";
import {
  Confirm, CustomerPicker, DateText, Empty, ErrorBox, Field, Loading, Modal, PageHead,
  Pagination, SearchInput, useToast,
} from "../components/ui";
import { EntryEditModal } from "../components/EntryEdit";
import { fmt, num } from "../lib/format";
import { preferredCurrency } from "../lib/prefs";
import { todaySql } from "../db/util";

export default function Transactions() {
  const { currencies, revision, refresh, company } = useApp();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState("");
  const dq = useDebounced(q);
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(params.get("new") === "1");
  const [deleting, setDeleting] = useState<any>(null);
  const [editing, setEditing] = useState<any>(null);
  const [customers, setCustomers] = useState<any[]>([]);

  useEffect(() => { loadCustomersForPicker().then(setCustomers); }, [revision]);
  const { data, loading, error, reload } = useAsync(async () => {
    const where = ["1=1"];
    const p: any[] = [];
    if (dq) { where.push("(t.transaction_from_account_name LIKE ? OR t.transaction_to_account_name LIKE ? OR t.description LIKE ? OR t.transaction_num LIKE ?)"); const l = `%${dq}%`; p.push(l, l, l, l); }
    if (status) { where.push("t.status=?"); p.push(status); }
    const w = where.join(" AND ");
    const n = Number(await scalar<number>(`SELECT COUNT(*) FROM transactions t WHERE ${w}`, p) ?? 0);
    const rows = await all<any>(
      `SELECT t.*, c.name AS ccy FROM transactions t LEFT JOIN currencies c ON c.uid=t.transaction_currency
       WHERE ${w} ORDER BY t.transaction_date DESC, t.id DESC LIMIT 25 OFFSET ?`, [...p, (page - 1) * 25]);
    return { rows, total: n, pages: Math.max(1, Math.ceil(n / 25)) };
  }, [dq, status, page, revision]);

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

  return (
    <>
      <PageHead title="لیست انتقالات" desc="انتقال وجه بین حساب‌ها با ثبت کمیشن"
        actions={<button className="btn btn-primary" onClick={() => setOpen(true)}><Plus size={16} /> انتقال جدید</button>} />
      <div className="card">
        <div className="toolbar">
          <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="حساب مبدأ، مقصد یا شرح…" style={{ flex: 1, minWidth: 200 }} />
          <select className="select" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} style={{ width: 130 }}>
            <option value="">همه وضعیت‌ها</option>
            <option value="pending">در انتظار</option>
            <option value="approved">تأییدشده</option>
            <option value="done">اجراشده</option>
          </select>
        </div>
        {error && <ErrorBox error={error} onRetry={reload} />}
        {loading && !data ? <Loading /> : data ? (
          <>
            <div className="table-wrap">
              {data.rows.length ? (
                <table className="tbl">
                  <thead>
                    <tr>
                      <th style={{ width: 44 }}>شماره</th>
                      <th>تاریخ</th>
                      <th>معامله #</th>
                      <th>حساب بنام</th>
                      <th>حساب جمع</th>
                      <th className="ltr">مبلغ بنام</th>
                      <th className="ltr">مبلغ جمع</th>
                      <th>تفصیل</th>
                      <th>وضعیت</th>
                      <th>به ذریعه</th>
                      <th style={{ width: 88 }}>عملیات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((t, i) => (
                      <tr key={t.uid}>
                        <td>{(page - 1) * 25 + i + 1}</td>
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
            <Pagination page={page} pages={data.pages} total={data.total} onPage={setPage} label="انتقال" />
          </>
        ) : null}
      </div>

      <TxModal open={open} onClose={() => setOpen(false)} currencies={currencies} customers={customers}
        onSaved={() => { reload(); refresh(); }} />
      <EntryEditModal open={!!editing} kind="transaction" row={editing} currencies={currencies} customers={customers}
        onClose={() => setEditing(null)} onSaved={() => { reload(); refresh(); }} />
      <Confirm open={!!deleting} onClose={() => setDeleting(null)} onConfirm={remove}
        text="این انتقال و قیدهای حساب مرتبط حذف شوند؟" />
    </>
  );
}

function TxModal({ open, onClose, currencies, customers, onSaved }: {
  open: boolean; onClose: () => void; currencies: any[]; customers: any[]; onSaved: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [queue, setQueue] = useState<any[]>([]);
  const emptyForm = () => ({
    date: todaySql(), num: "", currency: preferredCurrency(currencies), amount: "", fromAccount: "", toAccount: "",
    fromCommission: "", toCommission: "", description: "", status: "pending" as const,
  });
  const [f, setF] = useState<any>(emptyForm());
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));

  useEffect(() => {
    if (!open) return;
    setQueue([]);
    nextNumber("transactions", "transaction_num").then((n) => setF({ ...emptyForm(), num: n }));
  }, [open]);

  const nameOf = (uid: string) => customers.find((c) => c.uid === uid)?.name_full || uid || "—";

  function addRow() {
    if (!f.currency) return toast.push("واحد پول را انتخاب کنید", "error");
    if (!num(f.amount)) return toast.push("مبلغ را وارد کنید", "error");
    if (!f.fromAccount || !f.toAccount) return toast.push("حساب بنام و جمع را انتخاب کنید", "error");
    if (f.fromAccount === f.toAccount) return toast.push("حساب بنام و جمع نباید یکی باشد", "error");
    setQueue((q) => [...q, { ...f, amount: num(f.amount), fromCommission: num(f.fromCommission), toCommission: num(f.toCommission) }]);
    setF((x: any) => ({ ...x, amount: "", fromAccount: "", toAccount: "", fromCommission: "", toCommission: "", description: "" }));
  }

  async function submit() {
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

  const ccyName = (uid: string) => currencies.find((c) => c.uid === uid)?.name || "—";
  const totalFrom = queue.reduce((s, r) => s + num(r.fromCommission), 0);
  const totalTo = queue.reduce((s, r) => s + num(r.toCommission), 0);

  return (
    <Modal open={open} onClose={onClose} size="lg" title="ورود معامله"
      footer={<button className="entry-submit" disabled={busy} onClick={submit}>{busy ? <span className="spinner light" /> : "ثبت"}</button>}>
      <div className="entry-modal">
        <div className="entry-grid" style={{ marginBottom: 12 }}>
          <div className="entry-balance-line"><span>موجودی حساب بنام</span></div>
          <div />
          <div className="entry-balance-line"><span>موجودی حساب رسید</span></div>
          <div />
        </div>

        <div className="entry-grid">
          <Field label="تاریخ"><input className="input ltr" type="date" value={f.date} onChange={(e) => set("date", e.target.value)} /></Field>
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

        <button type="button" className="pill-add" style={{ marginTop: 12 }} onClick={addRow}>افزودن به لیست</button>

        <div className="entry-table-wrap">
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
      </div>
    </Modal>
  );
}
