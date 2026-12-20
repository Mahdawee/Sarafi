import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { BookOpen, CalendarDays, Printer, X } from "lucide-react";
import { useApp } from "../state/app";
import { t } from "../i18n/runtime";
import { useAsync } from "../lib/hooks";
import { all } from "../db/database";
import { DatePicker, DateText, Empty, Loading, PageHead, SearchInput } from "../components/ui";
import { fmt, num } from "../lib/format";
import { todaySql } from "../db/util";
import { formatCalendarTime, monthRange, toJalaliLong } from "../lib/jalali";
import { getPrefs, savePrefs, type RoznamchaFilter } from "../lib/prefs";

interface Entry {
  key: string; time: string; module: string; kind: RoznamchaFilter; description: string;
  debitAccount: string; creditAccount: string;
  debitCcy: string; debitAmount: number; creditCcy: string; creditAmount: number;
  user: string; raw: any;
}

export default function Roznamcha() {
  const { currencies, revision, company } = useApp();
  const navigate = useNavigate();
  const [date, setDate] = useState(todaySql());
  const [q, setQ] = useState("");
  const [params] = useSearchParams();
  const view = params.get("view") || "all";
  const [onlyCcy, setOnlyCcy] = useState("");
  const [filter, setFilter] = useState<RoznamchaFilter>(getPrefs().roznamchaFilter);
  const [scope, setScope] = useState<"day" | "month" | "all">(view === "all" ? "all" : "day");
  useEffect(() => { setScope(view === "all" ? "all" : "day"); }, [view]);

  const cmap = useMemo(() => new Map(currencies.map((c: any) => [c.uid, c])), [currencies]);
  const cname = (u: string) => cmap.get(u)?.name || "";

  const { data, loading } = useAsync(async () => {
    const month = scope === "month" ? monthRange() : null;
    const dParams = scope === "all" ? [] : month ? month : [date];
    const w = (col: string) => scope === "all" ? "1=1" : `${col} ${month ? "BETWEEN ? AND ?" : "=?"}`;
    const dayWhere = w("journal_date");
    const [journals, sent, rec, ex, tx, exp, cheques] = await Promise.all([
      all<any>(`SELECT * FROM journal WHERE ${dayWhere} ORDER BY sorting_date_time, id`, dParams),
      all<any>(`SELECT * FROM sent_hawala WHERE ${w("hawala_date")} AND COALESCE(status,'passed')<>'cancelled' ORDER BY sorting_date_time, id`, dParams),
      all<any>(`SELECT * FROM recieved_hawala WHERE (${w("rec_hawala_date")} OR ${w("status_date")}) AND COALESCE(cancelled,'no')<>'yes' ORDER BY sorting_date_time, id`, [...dParams, ...dParams]),
      all<any>(`SELECT * FROM exchange WHERE ${w("exchange_date")} ORDER BY sorting_date_time, id`, dParams),
      all<any>(`SELECT * FROM transactions WHERE ${w("transaction_date")} AND COALESCE(status,'pending')<>'cancelled' ORDER BY sorting_date_time, id`, dParams),
      all<any>(`SELECT * FROM expenses WHERE ${w("expense_date")} ORDER BY sorting_date_time, id`, dParams),
      all<any>(`SELECT * FROM cheques WHERE ${w("cheque_date")} AND COALESCE(status,'pending')<>'cancelled' ORDER BY sorting_date_time, id`, dParams),
    ]);
    const entries: Entry[] = [];
    for (const j of journals) {
      const credit = j.transaction_type === "credit";
      entries.push({
        key: "j" + j.uid, kind: "journal", time: j.sorting_date_time, module: "ژورنال",
        description: j.description || t(credit ? "رسیدگی" : "بردگی"),
        debitAccount: credit ? "—" : j.account_name || "",
        creditAccount: credit ? j.account_name || "" : "—",
        debitCcy: credit ? "" : j.paid_currency, debitAmount: credit ? 0 : num(j.paid_amount),
        creditCcy: credit ? j.recieved_currency : "", creditAmount: credit ? num(j.recieved_amount) : 0,
        user: j.user_name || "", raw: j,
      });
    }
    for (const h of sent) {
      entries.push({
        key: "s" + h.uid, kind: "hawala", time: h.sorting_date_time, module: "ارسالی",
        description: `حواله ${h.hawala_num} — ${h.sender_name || ""} به ${h.reciever_name || ""}`,
        debitAccount: h.from_account_name || t("صندوق"), creditAccount: h.to_account_name || h.reciever_name || "",
        debitCcy: h.send_currency, debitAmount: num(h.send_amount),
        creditCcy: h.recieved_currency, creditAmount: num(h.recieved_amount),
        user: h.user_name || "", raw: h,
      });
    }
    for (const h of rec) {
      entries.push({
        key: "r" + h.uid, kind: "hawala", time: h.sorting_date_time, module: "دریافتی",
        description: `حواله ${h.rec_hawala_num} — ${h.sender_name || ""} به ${h.reciever_name || ""}`,
        debitAccount: h.from_account_name || "", creditAccount: h.to_account_name || (h.status === "pending" ? t("در انتظار") : ""),
        debitCcy: h.send_currency, debitAmount: num(h.send_amount),
        creditCcy: h.rec_currency, creditAmount: h.status === "pending" ? 0 : num(h.rec_amount),
        user: h.user_name || "", raw: h,
      });
    }
    for (const e of ex) {
      entries.push({
        key: "e" + e.uid, kind: "exchange", time: e.sorting_date_time, module: "تبادله",
        description: e.description || "خرید و فروش اسعار",
        debitAccount: e.sale_account_name || "", creditAccount: e.purchase_account_name || "",
        debitCcy: e.sale_currency, debitAmount: num(e.sale_amount),
        creditCcy: e.purchase_currency, creditAmount: num(e.purchase_amount),
        user: e.user_name || "", raw: e,
      });
    }
    for (const t of tx) {
      entries.push({
        key: "t" + t.uid, kind: "transfer", time: t.sorting_date_time, module: "انتقال",
        description: t.description || `انتقال نمبر ${t.transaction_num || ""}`,
        debitAccount: t.transaction_from_account_name || "", creditAccount: t.transaction_to_account_name || "",
        debitCcy: t.transaction_currency,
        debitAmount: num(t.transaction_debit_amount) || num(t.transaction_amount) + num(t.transaction_from_commission),
        creditCcy: t.transaction_currency,
        creditAmount: num(t.transaction_credit_amount) || num(t.transaction_amount) + num(t.transaction_to_commission),
        user: t.user_name || "", raw: t,
      });
    }
    for (const e of exp) {
      entries.push({
        key: "x" + e.uid, kind: "expense", time: e.sorting_date_time, module: "مصرف",
        description: `${e.expense_title || ""} ${e.description ? "— " + e.description : ""}`,
        debitAccount: e.expense_category_name || t("مصرف"), creditAccount: t("صندوق شرکت"),
        debitCcy: e.expense_type === "exchange_expense" && e.expense_currency_2 ? e.expense_currency_2 : e.expense_currency_1,
        debitAmount: e.expense_type === "exchange_expense" && e.expense_amount_2 ? num(e.expense_amount_2) : num(e.expense_amount_1),
        creditCcy: e.expense_type === "exchange_expense" && e.expense_currency_2 ? e.expense_currency_2 : e.expense_currency_1,
        creditAmount: e.expense_type === "exchange_expense" && e.expense_amount_2 ? num(e.expense_amount_2) : num(e.expense_amount_1),
        user: e.user_name || "", raw: e,
      });
    }
    for (const c of cheques) {
      entries.push({
        key: "c" + c.uid, kind: "cheque", time: c.sorting_date_time, module: "چک",
        description: `چک ${c.cheque_num || ""} — ${c.description || ""}`,
        debitAccount: c.account_name || "", creditAccount: c.status === "passed" ? t("صندوق") : t("در جریان"),
        debitCcy: c.cheque_currency, debitAmount: num(c.cheque_amount),
        creditCcy: c.cheque_currency, creditAmount: num(c.cheque_amount),
        user: c.user_name || "", raw: c,
      });
    }
    entries.sort((a, b) => String(a.time || "").localeCompare(String(b.time || "")));

    const summary = new Map<string, { d: number; c: number }>();
    for (const e of entries) {
      if (e.debitAmount) {
        const s = summary.get(e.debitCcy) || { d: 0, c: 0 }; s.d += e.debitAmount; summary.set(e.debitCcy, s);
      }
      if (e.creditAmount) {
        const s = summary.get(e.creditCcy) || { d: 0, c: 0 }; s.c += e.creditAmount; summary.set(e.creditCcy, s);
      }
    }
    return { entries, summary: [...summary.entries()].map(([uid, v]) => ({ uid, ...v })) };
  }, [date, scope, revision, currencies.length]);

  const summary = (() => {
    const m = new Map<string, { d: number; c: number }>();
    for (const e of (data?.entries || [])) {
      if (filter === "hawala" ? e.kind !== "hawala" : filter !== "all" && e.kind !== filter) continue;
      if (view === "single" && onlyCcy && e.debitCcy !== onlyCcy && e.creditCcy !== onlyCcy) continue;
      if (e.debitAmount) { const v = m.get(e.debitCcy) || { d: 0, c: 0 }; v.d += e.debitAmount; m.set(e.debitCcy, v); }
      if (e.creditAmount) { const v = m.get(e.creditCcy) || { d: 0, c: 0 }; v.c += e.creditAmount; m.set(e.creditCcy, v); }
    }
    return [...m.entries()].map(([uid, v]) => ({ uid, ...v }));
  })();

  const filtered = (data?.entries || []).filter((e) => {
    if (filter === "hawala" && e.kind !== "hawala") return false;
    if (filter !== "all" && filter !== "hawala" && e.kind !== filter) return false;
    if (view === "single" && onlyCcy && e.debitCcy !== onlyCcy && e.creditCcy !== onlyCcy) return false;
    if (!q) return true;
    const s = `${e.description} ${e.debitAccount} ${e.creditAccount} ${e.module}`.toLowerCase();
    return s.includes(q.toLowerCase());
  });

  return (
    <>
      <PageHead title={view === "single" ? "روزنامچه ۲ — یک ارز" : view === "daily" ? "روزنامچه ۳ — معاملات روزانه" : "روزنامچه"}
        desc={`دفتر روزانه — ${toJalaliLong(date)}`}
        actions={<><button className="btn" onClick={() => window.print()}><Printer size={15} /> چاپ</button><button className="btn btn-primary" onClick={() => navigate("/journal?new=1")}><BookOpen size={15} /> ثبت سند</button></>} />

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="toolbar" style={{ borderRadius: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <CalendarDays size={16} style={{ color: "var(--muted-2)" }} />
            <select className="select" value={scope} onChange={(e) => setScope(e.target.value as any)} style={{ width: 115 }} aria-label="بازهٔ روزنامچه">
              <option value="day">همین روز</option>
              <option value="month">این ماه</option>
              <option value="all">همه روزها</option>
            </select>
            <DatePicker className="input" value={date} onChange={(e) => setDate(e.target.value)} style={{ width: 160 }} disabled={scope !== "day"} />
            {view === "single" && (
              <select className="select" value={onlyCcy} onChange={(e) => setOnlyCcy(e.target.value)} style={{ width: 150 }}>
                <option value="">همه ارزها</option>
                {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
              </select>
            )}
            <span style={{ fontSize: 10.5, color: "var(--muted-2)" }}>{scope === "all" ? "همهٔ تاریخ‌ها" : scope === "month" ? "ماه جاری" : toJalaliLong(date)}</span>
          </div>
          <button className="btn btn-sm" onClick={() => setDate(todaySql())}>امروز</button>
          <select className="select" value={filter} title="فیلتر پیش‌فرض روزنامچه"
            style={{ width: 160, flex: "0 0 160px" }}
            onChange={(e) => { const v = e.target.value as RoznamchaFilter; setFilter(v); savePrefs({ roznamchaFilter: v }); }}>
            <option value="all">همه معاملات</option>
            <option value="hawala">فقط حواله‌ها</option>
            <option value="journal">فقط ژورنال</option>
            <option value="exchange">فقط تبادله</option>
            <option value="transfer">فقط انتقالات</option>
            <option value="expense">فقط مصارف</option>
            <option value="cheque">فقط چک‌ها</option>
          </select>
          <SearchInput value={q} onChange={setQ} placeholder="جستجو در روزنامچه…" style={{ marginRight: "auto", width: 250 }} />
          {q && <button className="btn btn-sm btn-ghost" onClick={() => setQ("")}><X size={13} /></button>}
        </div>
      </div>

      <div className="grid grid-4" style={{ marginBottom: 16 }}>
        <div className="stat hero">
          <div className="label">تعداد اسناد روز</div>
          <div className="value">{filtered.length.toLocaleString("fa-AF")}</div>
          <div className="foot">در {toJalaliLong(date)}</div>
        </div>
        {summary.slice(0, 3).map((s) => (
          <div className="stat" key={s.uid}>
            <div className="label">{cname(s.uid)} — جمع روز</div>
            <div className="value" dir="ltr" style={{ fontSize: 19 }}>{fmt(s.c)}</div>
            <div className="foot">بنام: <b dir="ltr">{fmt(s.d)}</b></div>
          </div>
        ))}
      </div>

      <div className="card">
        {loading ? <Loading /> : filtered.length ? (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>ساعت</th><th>ماژول</th><th>شرح</th><th>بدهکار (بنام)</th><th>بستانکار (جمع)</th><th className="ltr">مبلغ</th><th>کاربر</th></tr></thead>
              <tbody>
                {filtered.map((e) => (
                  <tr key={e.key}>
                    <td style={{ fontSize: 10, color: "var(--muted-2)" }}>{formatCalendarTime(e.time)}</td>
                    <td><span className={`chip ${e.module === "ژورنال" ? "blue" : e.module === "ارسالی" ? "violet" : e.module === "دریافتی" ? "green" : e.module === "تبادله" ? "gold" : "gray"}`}>{e.module}</span></td>
                    <td style={{ fontSize: 11.5 }}>{e.description}</td>
                    <td style={{ fontSize: 11 }}>{e.debitAccount || "—"}</td>
                    <td style={{ fontSize: 11 }}>{e.creditAccount || "—"}</td>
                    <td className="ltr" style={{ fontSize: 11 }}>
                      {e.debitAmount ? <div style={{ color: "#a4401f" }}>{fmt(e.debitAmount)} <span style={{ fontSize: 9, color: "var(--muted-2)" }}>{cname(e.debitCcy)}</span></div> : null}
                      {e.creditAmount ? <div style={{ color: "var(--green)" }}>{fmt(e.creditAmount)} <span style={{ fontSize: 9, color: "var(--muted-2)" }}>{cname(e.creditCcy)}</span></div> : null}
                    </td>
                    <td style={{ fontSize: 10, color: "var(--muted-2)" }}>{e.user || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty title="در این روز سندی ثبت نشده" desc="تاریخ دیگری را انتخاب کنید یا سند جدید ثبت کنید" />}
      </div>
    </>
  );
}
