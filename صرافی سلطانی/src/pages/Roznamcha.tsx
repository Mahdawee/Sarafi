import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowDownLeft, ArrowUpRight, BookOpen, CalendarDays, ChefHat, Printer, Scale, Wallet, X,
} from "lucide-react";
import { useApp } from "../state/app";
import { t } from "../i18n/runtime";
import { useAsync } from "../lib/hooks";
import { all } from "../db/database";
import { DatePicker, DateText, Empty, ErrorBox, Loading, PageHead, Pagination, SearchInput } from "../components/ui";
import { fmt, num } from "../lib/format";
import { todaySql } from "../db/util";
import { addDays, formatCalendarTime, monthRange, toJalaliLong } from "../lib/jalali";
import { getPrefs, isCurrencyHidden, savePrefs, type RoznamchaFilter } from "../lib/prefs";

type View = "cash" | "ledger" | "daily";
type ModuleKind = "journal" | "sent" | "received" | "exchange" | "transfer" | "expense" | "cheque";
type Scope = "day" | "month" | "all";

interface Entry {
  key: string; date: string; time: string; module: string; kind: ModuleKind; description: string;
  debitAccount: string; creditAccount: string;
  debitCcy: string; debitAmount: number; creditCcy: string; creditAmount: number;
  user: string; cash: boolean; raw: any;
}

interface CashRow {
  key: string; date: string; time: string; module: string; description: string;
  ccy: string; inAmount: number; outAmount: number; user: string; raw: any;
}

const MODULE_LABEL: Record<ModuleKind, string> = {
  journal: "ژورنال",
  sent: "حوالهٔ ارسالی",
  received: "حوالهٔ دریافتی",
  exchange: "تبادله",
  transfer: "انتقال",
  expense: "مصرف",
  cheque: "چک",
};

function moduleChip(kind: ModuleKind) {
  return kind === "journal" ? "blue" : kind === "sent" ? "violet" : kind === "received" ? "green"
    : kind === "exchange" ? "gold" : kind === "expense" ? "red" : kind === "transfer" ? "amber" : "gray";
}

function viewFromParam(v: string | null): View {
  if (v === "ledger" || v === "single") return "ledger";
  if (v === "daily") return "daily";
  return "cash";
}

export default function Roznamcha() {
  const { currencies, revision, company } = useApp();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const view = viewFromParam(params.get("view"));
  const [date, setDate] = useState(todaySql());
  const [scope, setScope] = useState<Scope>("day");
  const [q, setQ] = useState("");
  const [mode, setMode] = useState<RoznamchaFilter>(getPrefs().roznamchaFilter);
  const [module, setModule] = useState<string>("");
  const [onlyCcy, setOnlyCcy] = useState("");
  const [cashCcy, setCashCcy] = useState("all");
  const [ledgerPage, setLedgerPage] = useState(1);

  useEffect(() => { setScope("day"); setLedgerPage(1); }, [view]);
  useEffect(() => { setLedgerPage(1); }, [q, mode, module, onlyCcy, scope, date]);

  const visibleCurrencies = useMemo(
    () => currencies.filter((c: any) => !isCurrencyHidden(c)),
    [currencies]
  );
  const topCurrencies = visibleCurrencies.slice(0, 3);
  const cmap = useMemo(() => new Map(currencies.map((c: any) => [c.uid, c])), [currencies]);
  const cname = (u: string) => cmap.get(u)?.name || "";
  const csym = (u: string) => cmap.get(u)?.symbol || cname(u) || "";

  const range = useMemo<[string, string]>(() => {
    if (scope === "all") return ["", ""];
    if (scope === "month") return monthRange(date);
    return [date, date];
  }, [scope, date]);

  const { data, loading, error, reload } = useAsync(async () => {
    const [start, end] = range;
    const scoped = scope !== "all";
    const dParams = scoped ? [start, end] : [];
    const w = (col: string) => scoped ? `${col} BETWEEN ? AND ?` : "1=1";

    const [journals, sent, rec, ex, tx, exp, cheques] = await Promise.all([
      all<any>(`SELECT * FROM journal WHERE ${w("journal_date")} ORDER BY sorting_date_time, id`, dParams),
      all<any>(`SELECT * FROM sent_hawala WHERE ${w("hawala_date")} AND COALESCE(status,'passed')<>'cancelled' ORDER BY sorting_date_time, id`, dParams),
      all<any>(`SELECT * FROM recieved_hawala WHERE (${w("rec_hawala_date")} OR ${w("status_date")}) AND COALESCE(cancelled,'no')<>'yes' ORDER BY sorting_date_time, id`, scoped ? [...dParams, ...dParams] : []),
      all<any>(`SELECT * FROM exchange WHERE ${w("exchange_date")} ORDER BY sorting_date_time, id`, dParams),
      all<any>(`SELECT * FROM transactions WHERE ${w("transaction_date")} AND COALESCE(status,'pending')<>'cancelled' ORDER BY sorting_date_time, id`, dParams),
      all<any>(`SELECT * FROM expenses WHERE ${w("expense_date")} ORDER BY sorting_date_time, id`, dParams),
      all<any>(`SELECT * FROM cheques WHERE ${w("cheque_date")} AND COALESCE(status,'pending')<>'cancelled' ORDER BY sorting_date_time, id`, dParams),
    ]);

    const entries: Entry[] = [];
    const isCompany = (u: any) => !!u && String(u) === String(company.uid);
    for (const j of journals) {
      const credit = j.transaction_type === "credit";
      entries.push({
        key: "j" + j.uid, date: j.journal_date, time: j.sorting_date_time, module: "ژورنال",
        kind: "journal", description: j.description || t(credit ? "رسیدگی" : "بردگی"),
        debitAccount: credit ? "—" : j.account_name || "",
        creditAccount: credit ? j.account_name || "" : "—",
        debitCcy: credit ? "" : j.paid_currency, debitAmount: credit ? 0 : num(j.paid_amount),
        creditCcy: credit ? j.recieved_currency : "", creditAmount: credit ? num(j.recieved_amount) : 0,
        user: j.user_name || "", cash: isCompany(j.account), raw: j,
      });
    }
    for (const h of sent) {
      entries.push({
        key: "s" + h.uid, date: h.hawala_date, time: h.sorting_date_time, module: "ارسالی",
        kind: "sent", description: `حواله ${h.hawala_num} — ${h.sender_name || ""} به ${h.reciever_name || ""}`,
        debitAccount: h.from_account_name || t("صندوق"), creditAccount: h.to_account_name || h.reciever_name || "",
        debitCcy: h.send_currency, debitAmount: num(h.send_amount),
        creditCcy: h.recieved_currency, creditAmount: num(h.recieved_amount),
        user: h.user_name || "",
        cash: h.hawala_type === "sent_hawala_cash" || isCompany(h.from_account), raw: h,
      });
    }
    for (const h of rec) {
      entries.push({
        key: "r" + h.uid, date: h.rec_hawala_date || h.status_date, time: h.sorting_date_time, module: "دریافتی",
        kind: "received", description: `حواله ${h.rec_hawala_num} — ${h.sender_name || ""} به ${h.reciever_name || ""}`,
        debitAccount: h.from_account_name || "", creditAccount: h.to_account_name || (h.status === "pending" ? t("در انتظار") : ""),
        debitCcy: h.send_currency, debitAmount: num(h.send_amount),
        creditCcy: h.rec_currency, creditAmount: h.status === "pending" ? 0 : num(h.rec_amount),
        user: h.user_name || "", cash: isCompany(h.to_account) || /cash/i.test(String(h.rec_hawala_type || "")), raw: h,
      });
    }
    for (const e of ex) {
      entries.push({
        key: "e" + e.uid, date: e.exchange_date, time: e.sorting_date_time, module: "تبادله",
        kind: "exchange", description: e.description || "خرید و فروش اسعار",
        debitAccount: e.sale_account_name || "", creditAccount: e.purchase_account_name || "",
        debitCcy: e.sale_currency, debitAmount: num(e.sale_amount),
        creditCcy: e.purchase_currency, creditAmount: num(e.purchase_amount),
        user: e.user_name || "", cash: e.exchange_type === "cash_exchange" || isCompany(e.purchase_account) || isCompany(e.sale_account), raw: e,
      });
    }
    for (const row of tx) {
      entries.push({
        key: "t" + row.uid, date: row.transaction_date, time: row.sorting_date_time, module: "انتقال",
        kind: "transfer", description: row.description || `انتقال نمبر ${row.transaction_num || ""}`,
        debitAccount: row.transaction_from_account_name || "", creditAccount: row.transaction_to_account_name || "",
        debitCcy: row.transaction_currency,
        debitAmount: num(row.transaction_debit_amount) || num(row.transaction_amount) + num(row.transaction_from_commission),
        creditCcy: row.transaction_currency,
        creditAmount: num(row.transaction_credit_amount) || num(row.transaction_amount) + num(row.transaction_to_commission),
        user: row.user_name || "", cash: isCompany(row.transaction_from_account) || isCompany(row.transaction_to_account), raw: row,
      });
    }
    for (const e of exp) {
      const ccy = e.expense_type === "exchange_expense" && e.expense_currency_2 ? e.expense_currency_2 : e.expense_currency_1;
      const amt = e.expense_type === "exchange_expense" && e.expense_amount_2 ? num(e.expense_amount_2) : num(e.expense_amount_1);
      entries.push({
        key: "x" + e.uid, date: e.expense_date, time: e.sorting_date_time, module: "مصرف",
        kind: "expense", description: `${e.expense_title || ""}${e.description ? " — " + e.description : ""}`,
        debitAccount: e.expense_category_name || t("مصرف"), creditAccount: t("صندوق شرکت"),
        debitCcy: ccy, debitAmount: amt, creditCcy: ccy, creditAmount: amt,
        user: e.user_name || "", cash: true, raw: e,
      });
    }
    for (const c of cheques) {
      entries.push({
        key: "c" + c.uid, date: c.cheque_date, time: c.sorting_date_time, module: "چک",
        kind: "cheque", description: `چک ${c.cheque_num || ""} — ${c.description || ""}`,
        debitAccount: c.account_name || "", creditAccount: c.status === "passed" ? t("صندوق") : t("در جریان"),
        debitCcy: c.cheque_currency, debitAmount: num(c.cheque_amount),
        creditCcy: c.cheque_currency, creditAmount: num(c.cheque_amount),
        user: c.user_name || "", cash: isCompany(c.account), raw: c,
      });
    }
    entries.sort((a, b) => String(a.time || a.date || "").localeCompare(String(b.time || b.date || "")));

    // دفتر دخل/کیش: قیدهای حساب شرکت؛ جمع = آمد و برد = رفت
    let cashRows: CashRow[] = [];
    let opening: Array<{ currency: string; net: number }> = [];
    if (company.uid) {
      const cashWhere = scoped ? "AND statement_date BETWEEN ? AND ?" : "";
      const rawCash = await all<any>(
        `SELECT * FROM statement WHERE customer=? ${cashWhere} ORDER BY statement_date, sorting_date_time, id`,
        scoped ? [company.uid, start, end] : [company.uid]
      );
      cashRows = rawCash.map((r) => ({
        key: "cash" + r.id, date: r.statement_date, time: r.sorting_date_time,
        module: r.module_name || "", description: r.description || "",
        ccy: r.currency, inAmount: num(r.credit), outAmount: num(r.debit),
        user: r.user_name || "", raw: r,
      })).filter((r) => r.inAmount || r.outAmount);
      if (scoped) {
        opening = await all<any>(
          `SELECT currency, SUM(CAST(credit AS REAL))-SUM(CAST(debit AS REAL)) AS net
           FROM statement WHERE customer=? AND statement_date < ? GROUP BY currency`,
          [company.uid, start]
        ).then((rows) => rows.map((r) => ({ currency: String(r.currency), net: num(r.net) })));
      }
    }
    return { entries, cashRows, opening };
  }, [date, scope, revision, currencies.length, company.uid]);

  function setModeAndSave(v: RoznamchaFilter) {
    setMode(v);
    savePrefs({ roznamchaFilter: v });
  }

  const entries = data?.entries || [];
  const cashRowsAll = data?.cashRows || [];
  const cashRows = useMemo(() => {
    const ids = new Set(visibleCurrencies.map((c: any) => String(c.uid)));
    return cashRowsAll.filter((r) => ids.has(String(r.ccy)));
  }, [cashRowsAll, visibleCurrencies]);

  const cashTotals = useMemo(() => {
    const m = new Map<string, { open: number; in: number; out: number; count: number }>();
    for (const c of visibleCurrencies) m.set(String(c.uid), { open: 0, in: 0, out: 0, count: 0 });
    for (const r of data?.opening || []) {
      if (!m.has(r.currency)) continue;
      m.get(r.currency)!.open += r.net;
    }
    for (const r of cashRows) {
      const row = m.get(r.ccy);
      if (!row) continue;
      row.in += r.inAmount; row.out += r.outAmount; row.count += 1;
    }
    return m;
  }, [cashRows, data?.opening, visibleCurrencies]);

  const cashCards = topCurrencies.map((c: any) => {
    const v = cashTotals.get(String(c.uid)) || { open: 0, in: 0, out: 0, count: 0 };
    return { ...c, open: v.open, in: v.in, out: v.out, close: v.open + v.in - v.out, diff: v.in - v.out, count: v.count };
  });

  const cashCurrencyFiltered = cashCcy === "all" ? cashRows : cashRows.filter((r) => r.ccy === cashCcy);
  const cashIn = cashCurrencyFiltered.filter((r) => r.inAmount > 0);
  const cashOut = cashCurrencyFiltered.filter((r) => r.outAmount > 0);
  const panelTotals = (rows: CashRow[], field: "inAmount" | "outAmount") => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(r.ccy, (m.get(r.ccy) || 0) + r[field]);
    return [...m.entries()];
  };

  const moduleFiltered = useMemo(() => entries.filter((e) => {
    if (mode === "cash" && !e.cash) return false;
    if (module && e.kind !== module) return false;
    if (onlyCcy && e.debitCcy !== onlyCcy && e.creditCcy !== onlyCcy) return false;
    if (!q.trim()) return true;
    const needle = q.toLowerCase();
    return `${e.description} ${e.debitAccount} ${e.creditAccount} ${e.module} ${e.user}`.toLowerCase().includes(needle);
  }), [entries, mode, module, onlyCcy, q]);

  const ledgerPageSize = 40;
  const ledgerRows = moduleFiltered.slice((ledgerPage - 1) * ledgerPageSize, ledgerPage * ledgerPageSize);

  const moduleSummary = useMemo(() => {
    const m = new Map<string, { module: ModuleKind; ccy: string; count: number; debit: number; credit: number }>();
    for (const e of entries) {
      const add = (ccy: string, debit: number, credit: number) => {
        if (!ccy || (!debit && !credit)) return;
        const key = `${e.kind}|${ccy}`;
        const row = m.get(key) || { module: e.kind, ccy, count: 0, debit: 0, credit: 0 };
        row.count += 1; row.debit += debit; row.credit += credit; m.set(key, row);
      };
      add(e.debitCcy, e.debitAmount, 0);
      add(e.creditCcy, 0, e.creditAmount);
    }
    const rank = new Map(visibleCurrencies.map((c: any, i: number) => [String(c.uid), i]));
    return [...m.values()].sort((a, b) => a.module.localeCompare(b.module) || (rank.get(a.ccy) ?? 99) - (rank.get(b.ccy) ?? 99));
  }, [entries, visibleCurrencies]);

  const title = view === "cash" ? "روزنامچه ۱ — دخل و کیش"
    : view === "ledger" ? "روزنامچه ۲ — دفتر معاملات" : "روزنامچه ۳ — بستن روز";
  const desc = view === "cash" ? "آمد و رفت نقدی حساب شرکت، دخل امروز و دیروز برای سه ارز"
    : view === "ledger" ? "همهٔ معاملات روزنامه با فیلتر همه یا فقط نقد" : "خلاصهٔ بستن روز، تفاوت دخل و جمع ماژول‌ها";

  return (
    <>
      <PageHead title={title} desc={desc}
        actions={<>
          <button className="btn" onClick={() => window.print()}><Printer size={15} /> چاپ</button>
          <button className="btn btn-primary" onClick={() => navigate("/journal?new=1")}><BookOpen size={15} /> ثبت سند</button>
        </>} />

      <div className="roz-view-tabs no-print">
        {([
          ["cash", "دخل و کیش", Wallet],
          ["ledger", "دفتر معاملات", Scale],
          ["daily", "بستن روز", ChefHat],
        ] as const).map(([id, label, Icon]) => (
          <button key={id} type="button" className={view === id ? "active" : ""} onClick={() => navigate(`/roznamcha?view=${id}`)}>
            <Icon size={14} /> {label}
          </button>
        ))}
      </div>

      <div className="card roz-toolbar-card no-print">
        <div className="toolbar" style={{ borderRadius: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <CalendarDays size={16} style={{ color: "var(--muted-2)" }} />
            <select className="select" value={scope} onChange={(e) => setScope(e.target.value as Scope)} style={{ width: 112 }} aria-label="بازهٔ روزنامچه">
              <option value="day">همین روز</option>
              <option value="month">این ماه</option>
              <option value="all">همه روزها</option>
            </select>
            <DatePicker className="input" value={date} onChange={(e) => setDate(e.target.value)} style={{ width: 150 }} disabled={scope === "all"} />
            <span style={{ fontSize: 10.5, color: "var(--muted-2)" }}>
              {scope === "all" ? "همهٔ تاریخ‌ها" : scope === "month" ? `ماه ${toJalaliLong(date).split(" ").slice(1).join(" ")}` : toJalaliLong(date)}
            </span>
            <button className="btn btn-sm" onClick={() => setDate(todaySql())}>امروز</button>
          </div>
          {view !== "daily" && (
            <div className="roz-mode" role="group" aria-label="همه معاملات یا فقط نقد">
              <button type="button" className={view === "ledger" && mode === "all" ? "active" : ""}
                onClick={() => { setModeAndSave("all"); if (view !== "ledger") navigate("/roznamcha?view=ledger"); }}>
                همه معاملات
              </button>
              <button type="button" className={view === "cash" || (view === "ledger" && mode === "cash") ? "active" : ""}
                onClick={() => { setModeAndSave("cash"); if (view !== "ledger") navigate("/roznamcha?view=ledger"); }}>
                فقط نقدها
              </button>
            </div>
          )}
          {view === "ledger" && (
            <>
              <select className="select" value={module} onChange={(e) => setModule(e.target.value)} style={{ width: 145 }}>
                <option value="">همه ماژول‌ها</option>
                {Object.entries(MODULE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <select className="select" value={onlyCcy} onChange={(e) => setOnlyCcy(e.target.value)} style={{ width: 130 }}>
                <option value="">همه ارزها</option>
                {visibleCurrencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
              </select>
              <SearchInput value={q} onChange={setQ} placeholder="جستجو در شرح، حساب یا کاربر…" style={{ marginRight: "auto", width: 250 }} />
              {q && <button className="btn btn-sm btn-ghost" onClick={() => setQ("")}><X size={13} /></button>}
            </>
          )}
        </div>
      </div>

      {error && <ErrorBox error={error} onRetry={reload} />}
      {loading && !data ? <Loading /> : view === "cash" ? (
        <CashBook
          cards={cashCards} scope={scope} cashRows={cashRows} cashIn={cashIn} cashOut={cashOut}
          cashCcy={cashCcy} setCashCcy={setCashCcy} topCurrencies={topCurrencies}
          panelTotals={panelTotals} cashTotals={cashTotals} cname={cname} csym={csym}
        />
      ) : view === "ledger" ? (
        <div className="card">
          <div className="roz-summary-strip">
            <span><b>{moduleFiltered.length.toLocaleString("fa-AF")}</b> ردیف</span>
            <span>از {entries.length.toLocaleString("fa-AF")} معامله</span>
            {mode === "cash" && <span className="chip amber">فقط نقدها</span>}
            {module && <span className="chip blue">{MODULE_LABEL[module as ModuleKind]}</span>}
          </div>
          {moduleFiltered.length ? (
            <>
              <div className="table-wrap">
                <table className="tbl tbl-roz">
                  <thead>
                    <tr>
                      {scope !== "day" && <th>تاریخ</th>}
                      <th>ساعت</th>
                      <th>ماژول</th>
                      <th>شرح</th>
                      <th>از / به حساب</th>
                      <th>بنام</th>
                      <th>جمع</th>
                      <th>کاربر</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ledgerRows.map((e) => (
                      <tr key={e.key}>
                        {scope !== "day" && <td><DateText value={e.date} /></td>}
                        <td style={{ fontSize: 10, color: "var(--muted-2)" }}>{formatCalendarTime(e.time)}</td>
                        <td><span className={`chip ${moduleChip(e.kind)}`}>{e.module}</span>{e.cash && <span className="chip green" style={{ marginInlineStart: 4 }}>نقد</span>}</td>
                        <td style={{ fontSize: 11.5, minWidth: 180 }}>{e.description || "—"}</td>
                        <td style={{ fontSize: 10.5 }}>
                          <div>{e.debitAccount || "—"}</div>
                          {e.creditAccount && e.creditAccount !== e.debitAccount && <div style={{ color: "var(--muted-2)" }}>{e.creditAccount}</div>}
                        </td>
                        <td className="ltr" style={{ fontSize: 11 }}>
                          {e.debitAmount ? <div style={{ color: "var(--red)" }}>{fmt(e.debitAmount)} <small>{csym(e.debitCcy)}</small></div> : "—"}
                        </td>
                        <td className="ltr" style={{ fontSize: 11 }}>
                          {e.creditAmount ? <div style={{ color: "var(--green)" }}>{fmt(e.creditAmount)} <small>{csym(e.creditCcy)}</small></div> : "—"}
                        </td>
                        <td style={{ fontSize: 10, color: "var(--muted-2)" }}>{e.user || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination page={ledgerPage} pages={Math.max(1, Math.ceil(moduleFiltered.length / ledgerPageSize))}
                total={moduleFiltered.length} onPage={setLedgerPage} label="ردیف" />
            </>
          ) : <Empty title="در این بازه معامله‌ای پیدا نشد" desc="بازه یا فیلتر را تغییر دهید" />}
        </div>
      ) : (
        <DailyClose
          cards={cashCards} scope={scope} moduleSummary={moduleSummary}
          entries={entries} cashRows={cashRows} cname={cname} csym={csym}
        />
      )}
    </>
  );
}

function CashBook({
  cards, scope, cashIn, cashOut, cashCcy, setCashCcy, topCurrencies, panelTotals, cashTotals, cname, csym,
}: {
  cards: any[]; scope: Scope; cashRows: CashRow[]; cashIn: CashRow[]; cashOut: CashRow[];
  cashCcy: string; setCashCcy: (v: string) => void; topCurrencies: any[];
  panelTotals: (rows: CashRow[], field: "inAmount" | "outAmount") => [string, number][];
  cashTotals: Map<string, { open: number; in: number; out: number; count: number }>;
  cname: (u: string) => string; csym: (u: string) => string;
}) {
  const before = scope === "day" ? "دخل دیروز" : scope === "month" ? "دخل اول ماه" : "دخل شروع";
  const after = scope === "day" ? "دخل امروز" : scope === "month" ? "دخل آخر ماه" : "دخل فعلی";
  return (
    <div className="roz-cashbook">
      <div className="roz-cash-cards">
        {cards.length ? cards.map((c) => (
          <div className="card roz-cash-card" key={c.uid}>
            <div className="roz-cash-card-head">
              <div><span className="roz-cash-ccy">{c.name}</span><small>{c.symbol || c.name}</small></div>
              <span className={`chip ${c.diff >= 0 ? "green" : "red"}`}>{c.diff >= 0 ? "افزایش" : "کاهش"} {fmt(Math.abs(c.diff))}</span>
            </div>
            <div className="roz-cash-big" dir="ltr">{fmt(c.close)} <small>{c.symbol || ""}</small></div>
            <div className="roz-cash-mini">
              <div><span>{before}</span><b dir="ltr">{fmt(c.open)}</b></div>
              <div><span>{after}</span><b dir="ltr">{fmt(c.close)}</b></div>
              <div><span>تفاوت دخل‌ها</span><b dir="ltr" className={c.diff >= 0 ? "pos" : "neg"}>{c.diff >= 0 ? "+" : "−"}{fmt(Math.abs(c.diff))}</b></div>
            </div>
            <div className="roz-cash-foot">
              <span>آمد <b dir="ltr">{fmt(c.in)}</b></span>
              <span>رفت <b dir="ltr">{fmt(c.out)}</b></span>
              <span>{c.count.toLocaleString("fa-AF")} قید</span>
            </div>
          </div>
        )) : <div className="card"><Empty title="ارزی تنظیم نشده است" desc="از صفحهٔ اسعار، ارزها را تنظیم کنید" /></div>}
      </div>

      <div className="roz-cash-tabs">
        <button type="button" className={cashCcy === "all" ? "active" : ""} onClick={() => setCashCcy("all")}>همه ارزها</button>
        {topCurrencies.map((c: any) => (
          <button key={c.uid} type="button" className={cashCcy === c.uid ? "active" : ""} onClick={() => setCashCcy(c.uid)}>
            {c.name}
            <span>{cashTotals.get(String(c.uid)) ? fmt((cashTotals.get(String(c.uid))!.in - cashTotals.get(String(c.uid))!.out)) : "۰"}</span>
          </button>
        ))}
      </div>

      <div className="roz-cash-split">
        <div className="card roz-panel in">
          <div className="card-head">
            <div><h3><ArrowDownLeft size={16} /> آمدها</h3><div className="sub">پول وارد شده به صندوق / حساب شرکت</div></div>
            <span className="chip green">{cashIn.length.toLocaleString("fa-AF")} قید</span>
          </div>
          <div className="roz-panel-totals">
            {panelTotals(cashIn, "inAmount").map(([ccy, v]) => <span key={ccy}>{cname(ccy)}: <b dir="ltr">{fmt(v)}</b></span>)}
            {!cashIn.length && <span style={{ color: "var(--muted-2)" }}>موردی نیست</span>}
          </div>
          <div className="roz-cash-list">
            {cashIn.map((r) => <CashLine key={r.key} row={r} amount={r.inAmount} ccy={r.ccy} kind="in" csym={csym} />)}
            {!cashIn.length && <Empty title="آمدی ثبت نشده" desc="در این بازه پولی وارد صندوق نشده است" />}
          </div>
        </div>
        <div className="card roz-panel out">
          <div className="card-head">
            <div><h3><ArrowUpRight size={16} /> رفت‌ها</h3><div className="sub">پول خارج شده از صندوق / حساب شرکت</div></div>
            <span className="chip red">{cashOut.length.toLocaleString("fa-AF")} قید</span>
          </div>
          <div className="roz-panel-totals">
            {panelTotals(cashOut, "outAmount").map(([ccy, v]) => <span key={ccy}>{cname(ccy)}: <b dir="ltr">{fmt(v)}</b></span>)}
            {!cashOut.length && <span style={{ color: "var(--muted-2)" }}>موردی نیست</span>}
          </div>
          <div className="roz-cash-list">
            {cashOut.map((r) => <CashLine key={r.key} row={r} amount={r.outAmount} ccy={r.ccy} kind="out" csym={csym} />)}
            {!cashOut.length && <Empty title="رفتی ثبت نشده" desc="در این بازه پولی از صندوق خارج نشده است" />}
          </div>
        </div>
      </div>
    </div>
  );
}

function CashLine({ row, amount, ccy, kind, csym }: {
  row: CashRow; amount: number; ccy: string; kind: "in" | "out"; csym: (u: string) => string;
}) {
  return (
    <div className={`roz-cash-line ${kind}`}>
      <span className={`roz-cash-dot ${kind}`}>{kind === "in" ? <ArrowDownLeft size={13} /> : <ArrowUpRight size={13} />}</span>
      <div className="roz-cash-line-main">
        <b>{row.description || row.module || "قید نقدی"}</b>
        <span>{row.module || "—"} · {formatCalendarTime(row.time)} · {row.user || "سیستم"}</span>
      </div>
      <div className="roz-cash-line-amt" dir="ltr">
        {kind === "in" ? "+" : "−"}{fmt(amount)} <small>{csym(ccy)}</small>
      </div>
    </div>
  );
}

function DailyClose({ cards, scope, moduleSummary, entries, cname, csym }: {
  cards: any[]; scope: Scope; moduleSummary: Array<{ module: ModuleKind; ccy: string; count: number; debit: number; credit: number }>;
  entries: Entry[]; cashRows: CashRow[]; cname: (u: string) => string; csym: (u: string) => string;
}) {
  const before = scope === "day" ? "دخل دیروز" : "دخل آغاز دوره";
  const after = scope === "day" ? "دخل امروز" : "دخل پایان دوره";
  return (
    <div className="roz-daily">
      <div className="roz-cash-cards">
        {cards.map((c) => (
          <div className="card roz-cash-card" key={c.uid}>
            <div className="roz-cash-card-head"><div><span className="roz-cash-ccy">{c.name}</span><small>{c.symbol || c.name}</small></div></div>
            <div className="roz-cash-big" dir="ltr">{fmt(c.close)} <small>{c.symbol || ""}</small></div>
            <div className="roz-cash-mini">
              <div><span>{before}</span><b dir="ltr">{fmt(c.open)}</b></div>
              <div><span>{after}</span><b dir="ltr">{fmt(c.close)}</b></div>
              <div><span>تفاوت</span><b dir="ltr" className={c.diff >= 0 ? "pos" : "neg"}>{c.diff >= 0 ? "+" : "−"}{fmt(Math.abs(c.diff))}</b></div>
            </div>
          </div>
        ))}
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-head"><div><h3>جمع ماژول‌ها</h3><div className="sub">تعداد و جمع بنام/جمع هر ماژول به تفکیک ارز</div></div>
          <span className="chip blue">{entries.length.toLocaleString("fa-AF")} معامله</span>
        </div>
        {moduleSummary.length ? (
          <div className="table-wrap">
            <table className="tbl tbl-roz">
              <thead><tr><th>ماژول</th><th>ارز</th><th>تعداد</th><th>بنام</th><th>جمع</th><th>خالص</th></tr></thead>
              <tbody>
                {moduleSummary.map((r) => (
                  <tr key={`${r.module}-${r.ccy}`}>
                    <td><span className={`chip ${moduleChip(r.module)}`}>{MODULE_LABEL[r.module]}</span></td>
                    <td>{cname(r.ccy)}</td>
                    <td>{r.count.toLocaleString("fa-AF")}</td>
                    <td className="ltr">{fmt(r.debit)}</td>
                    <td className="ltr">{fmt(r.credit)}</td>
                    <td className={`ltr ${r.credit - r.debit >= 0 ? "pos" : "neg"}`}>{fmt(r.credit - r.debit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty title="در این بازه معامله‌ای نیست" desc="بازه را تغییر دهید" />}
      </div>

      <div className="notice info" style={{ marginTop: 14 }}>
        <div>
          <b>منطق بستن روز:</b> «آمد» جمع قیدهای بستانکار حساب شرکت و «رفت» جمع قیدهای بدهکار آن است.
          <div>دخل امروز = دخل دیروز + آمد − رفت.</div>
          <div>اختلاف دخل امروز و دیروز همان خالص آمد و رفت امروز است.</div>
        </div>
      </div>
    </div>
  );
}
