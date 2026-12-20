import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowDownLeft, ArrowUpRight, BookOpen, CalendarDays, ChefHat, Pencil, Printer, Scale, Trash2, Wallet, X,
} from "lucide-react";
import { useApp } from "../state/app";
import { t } from "../i18n/runtime";
import { useAsync, useTablePageSize } from "../lib/hooks";
import { all } from "../db/database";
import { Confirm, DatePicker, DateText, Empty, ErrorBox, Loading, PageHead, Pagination, SearchInput, useToast } from "../components/ui";
import { fmt, num } from "../lib/format";
import { todaySql } from "../db/util";
import { deleteByUid } from "../db/accounting";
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
  key: string; date: string; time: string; module: string; kind: ModuleKind; uid: string;
  description: string; ccy: string; inAmount: number; outAmount: number; user: string; raw: any;
}

const CASH_MODULE: Record<ModuleKind, string> = {
  journal: "Journal", sent: "Sent Hawala", received: "Rec Hawala", exchange: "Exchange",
  transfer: "Transaction", expense: "Expense", cheque: "Cheque",
};
const CASH_EDIT_ROUTE: Record<ModuleKind, string> = {
  journal: "/journal", sent: "/sent", received: "/received", exchange: "/exchange",
  transfer: "/transactions", expense: "/expenses", cheque: "/cheques",
};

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
  const { currencies, revision, company, refresh } = useApp();
  const toast = useToast();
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
  const [cashDeleting, setCashDeleting] = useState<CashRow | null>(null);
  const [ledgerPage, setLedgerPage] = useState(1);
  const [pageSize, setPageSize] = useTablePageSize();

  useEffect(() => { setScope("day"); setLedgerPage(1); }, [view]);
  useEffect(() => { setLedgerPage(1); }, [q, mode, module, onlyCcy, scope, date, pageSize]);
  useEffect(() => {
    const ids = new Set(currencies.filter((c: any) => !isCurrencyHidden(c)).map((c: any) => String(c.uid)));
    if (cashCcy !== "all" && !ids.has(String(cashCcy))) setCashCcy("all");
    if (onlyCcy && !ids.has(String(onlyCcy))) setOnlyCcy("");
  }, [currencies, cashCcy, onlyCcy]);

  const visibleCurrencies = useMemo(
    () => currencies.filter((c: any) => !isCurrencyHidden(c)),
    [currencies]
  );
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
      const credit = String(j.transaction_type || "").toLowerCase() === "credit";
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
      const isIncome = String(e.expense_type || "").toLowerCase() === "income";
      entries.push({
        key: "x" + e.uid, date: e.expense_date, time: e.sorting_date_time, module: "مصرف",
        kind: "expense", description: `${e.expense_title || ""}${e.description ? " — " + e.description : ""}`,
        debitAccount: isIncome ? t("صندوق شرکت") : e.expense_category_name || t("مصرف"),
        creditAccount: isIncome ? e.expense_category_name || t("مصرف") : t("صندوق شرکت"),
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

    // دفتر دخل/کیش — همان منابع و همان منطق Mastersoft:
    // ژورنال (اثر نقدی هر سطر) + تبادلهٔ نقدی + حوالهٔ ارسالی نقد + حوالهٔ دریافتی نقدِ اجراشده به شرکت + مصارف.
    // جدول روزنامچه: هر سطر فقط یک طرف (آمد یا رفت)؛ کارت‌ها: مجموع اثر نقدی هر دو طرف.
    type Flow = { date: string; ccy: string; inAmount: number; outAmount: number };
    const cashFlows: CashRow[] = [];
    const effects: Flow[] = [];
    let opening: Array<{ currency: string; net: number }> = [];
    let prior: Array<{ currency: string; net: number }> = [];
    if (company.uid) {
      const endCond = (col: string) => scoped ? `date(${col}) <= ?` : "1=1";
      const [allJournals, allExchanges, allSent, allRec, allExpenses, allTransfers, allCheques] = await Promise.all([
        all<any>(`SELECT * FROM journal WHERE ${endCond("journal_date")} ORDER BY journal_date, id`, scoped ? [end] : []),
        all<any>(`SELECT * FROM exchange WHERE ${endCond("exchange_date")} AND exchange_type='cash_exchange' ORDER BY exchange_date, id`, scoped ? [end] : []),
        all<any>(`SELECT * FROM sent_hawala WHERE ${endCond("hawala_date")} AND hawala_type='sent_hawala_cash' AND COALESCE(status,'passed')<>'cancelled' ORDER BY hawala_date, id`, scoped ? [end] : []),
        all<any>(`SELECT * FROM recieved_hawala WHERE date(COALESCE(NULLIF(status_date,''), rec_hawala_date)) <= ? AND status IN ('done','passed') AND COALESCE(cancelled,'no')<>'yes' AND to_account=? ORDER BY rec_hawala_date, id`, scoped ? [end, company.uid] : [end || "9999-12-31", company.uid]),
        all<any>(`SELECT * FROM expenses WHERE ${endCond("expense_date")} ORDER BY expense_date, id`, scoped ? [end] : []),
        all<any>(`SELECT * FROM transactions WHERE ${endCond("transaction_date")} AND COALESCE(status,'pending')<>'cancelled' ORDER BY transaction_date, id`, scoped ? [end] : []),
        all<any>(`SELECT * FROM cheques WHERE ${endCond("cheque_date")} AND status='passed' ORDER BY cheque_date, id`, scoped ? [end] : []),
      ]);

      const addEffect = (date: string, ccy: any, inAmt: any, outAmt: any) => {
        const c = String(ccy || ""), i = num(inAmt), o = num(outAmt);
        if (!c || (!i && !o)) return;
        effects.push({ date, ccy: c, inAmount: i, outAmount: o });
      };
      const addRow = (kind: "in" | "out", date: string, time: string, module: string, description: string, ccy: any, amount: any, user: any, sourceKind: ModuleKind, sourceUid: string) => {
        const c = String(ccy || ""), a = num(amount);
        if (!c || a <= 0) return;
        cashFlows.push({
          key: `${module}-${sourceUid}-${date}-${time}-${cashFlows.length}`,
          date, time, module, kind: sourceKind, uid: sourceUid, description: description.trim(), ccy: c,
          inAmount: kind === "in" ? a : 0, outAmount: kind === "out" ? a : 0,
          user: String(user || ""), raw: null,
        });
      };

      for (const j of allJournals) {
        const trans = String(j.transaction_type || "").toLowerCase() === "credit";
        const isExchange = String(j.journal_type) === "exchange";
        const isCompanyRow = String(j.account || "") === String(company.uid);
        const recCcy = j.recieved_currency, recAmt = j.recieved_amount;
        const paidCcy = j.paid_currency, paidAmt = j.paid_amount;
        const desc = String(j.description || "").trim() || `${trans ? "رسید از" : "پرداخت به"} ${j.account_name || ""}`;
        const d = String(j.journal_date || "").slice(0, 10);
        const tm = String(j.sorting_date_time || j.created_at || "");
        if (!isExchange) {
          if (trans) { addEffect(d, recCcy, recAmt, 0); addRow("in", d, tm, "ژورنال", desc, recCcy, recAmt, j.user_name, "journal", j.uid); }
          else { addEffect(d, paidCcy, 0, paidAmt); addRow("out", d, tm, "ژورنال", desc, paidCcy, paidAmt, j.user_name, "journal", j.uid); }
        } else if (isCompanyRow) {
          // نقد صندوق: هر دو طرف اثر می‌گذارند؛ در جدول (مانند Mastersoft) طرف خروج نمایش داده می‌شود.
          addEffect(d, recCcy, recAmt, 0);
          addEffect(d, paidCcy, 0, paidAmt);
          addRow("out", d, tm, "ژورنال", desc, paidCcy, paidAmt, j.user_name, "journal", j.uid);
        } else if (trans) {
          addEffect(d, paidCcy, paidAmt, 0);
          addRow("in", d, tm, "ژورنال", desc, paidCcy, paidAmt, j.user_name, "journal", j.uid);
        } else {
          addEffect(d, recCcy, 0, recAmt);
          addRow("out", d, tm, "ژورنال", desc, recCcy, recAmt, j.user_name, "journal", j.uid);
        }
      }

      for (const e of allExchanges) {
        const d = String(e.exchange_date || "").slice(0, 10);
        const tm = String(e.sorting_date_time || e.created_at || "");
        const base = String(e.description || "").trim();
        if (num(e.purchase_amount)) {
          const desc = `تبادله خرید (نقد) ${e.purchase_account_name || ""} ${base}`.trim();
          addEffect(d, e.purchase_currency, e.purchase_amount, 0);
          addRow("in", d, tm, "تبادله", desc, e.purchase_currency, e.purchase_amount, e.user_name, "exchange", e.uid);
        }
        if (num(e.sale_amount)) {
          const desc = `تبادله فروش (نقد) ${e.sale_account_name || ""} ${base}`.trim();
          addEffect(d, e.sale_currency, 0, e.sale_amount);
          addRow("out", d, tm, "تبادله", desc, e.sale_currency, e.sale_amount, e.user_name, "exchange", e.uid);
        }
      }

      for (const h of allSent) {
        const d = String(h.hawala_date || "").slice(0, 10);
        const tm = String(h.sorting_date_time || h.created_at || "");
        const desc = `حواله ارسالی نقد #${h.hawala_num || ""} ${h.sender_name || ""} → ${h.reciever_name || ""} ${h.description || ""}`.trim();
        addEffect(d, h.send_currency, h.send_amount, 0);
        addRow("in", d, tm, "حوالهٔ ارسالی", desc, h.send_currency, h.send_amount, h.user_name, "sent", h.uid);
      }

      for (const h of allRec) {
        const d = String(h.status_date || h.rec_hawala_date || "").slice(0, 10);
        const tm = String(h.sorting_date_time || h.created_at || "");
        const desc = `حواله دریافتی نقد اجرا #${h.rec_hawala_num || ""} ${h.sender_name || ""} → ${h.reciever_name || ""} ${h.description || ""}`.trim();
        addEffect(d, h.send_currency, 0, h.send_amount);
        addRow("out", d, tm, "حوالهٔ دریافتی", desc, h.send_currency, h.send_amount, h.user_name, "received", h.uid);
      }

      for (const e of allExpenses) {
        const d = String(e.expense_date || "").slice(0, 10);
        const tm = String(e.sorting_date_time || e.created_at || "");
        const desc = `مصرف: ${e.expense_title || ""} (${e.expense_category_name || e.expense_category || ""}) ${e.description || ""}`.trim();
        const isIncome = String(e.expense_type || "").toLowerCase() === "income";
        for (const part of [
          [e.expense_currency_1, e.expense_amount_1],
          [e.expense_currency_2, e.expense_amount_2],
        ] as any[]) {
          if (!part[0] || !num(part[1])) continue;
          addEffect(d, part[0], isIncome ? part[1] : 0, isIncome ? 0 : part[1]);
          addRow(isIncome ? "in" : "out", d, tm, "مصرف", desc, part[0], part[1], e.user_name, "expense", e.uid);
        }
      }

      // انتقالات و چک‌های پاس‌شده هم اگر یک طرفشان حساب شرکت باشد روی صندوق اثر دارند.
      for (const t of allTransfers) {
        const d = String(t.transaction_date || "").slice(0, 10);
        const tm = String(t.sorting_date_time || t.created_at || "");
        const fromCompany = isCompany(t.transaction_from_account) || isCompany(t.transaction_debit_account);
        const toCompany = isCompany(t.transaction_to_account) || isCompany(t.transaction_credit_account);
        if (fromCompany === toCompany) continue; // هر دو شرکت = جابه‌جایی داخلی؛ هیچ‌کدام = نقدی نیست
        const desc = `انتقال #${t.transaction_num || ""} ${t.transaction_from_account_name || ""} → ${t.transaction_to_account_name || ""} ${t.description || ""}`.trim();
        if (fromCompany) {
          const ccy = t.transaction_debit_currency || t.transaction_currency;
          const amt = num(t.transaction_debit_amount) || (num(t.transaction_amount) + num(t.transaction_from_commission));
          addEffect(d, ccy, 0, amt);
          addRow("out", d, tm, "انتقال", desc, ccy, amt, t.user_name, "transfer", t.uid);
        } else {
          const ccy = t.transaction_credit_currency || t.transaction_currency;
          const amt = num(t.transaction_credit_amount) || (num(t.transaction_amount) + num(t.transaction_to_commission));
          addEffect(d, ccy, amt, 0);
          addRow("in", d, tm, "انتقال", desc, ccy, amt, t.user_name, "transfer", t.uid);
        }
      }

      for (const q of allCheques) {
        const d = String(q.cheque_date || "").slice(0, 10);
        const tm = String(q.sorting_date_time || q.created_at || "");
        const ccy = q.cheque_currency;
        const amt = num(q.cheque_amount);
        if (!ccy || !amt) continue;
        const desc = `چک پاس‌شده #${q.cheque_num || ""} ${q.account_name || ""} ${q.description || ""}`.trim();
        if (isCompany(q.cheque_account)) {
          addEffect(d, ccy, 0, amt);
          addRow("out", d, tm, "چک", desc, ccy, amt, q.user_name, "cheque", q.uid);
        } else {
          addEffect(d, ccy, amt, 0);
          addRow("in", d, tm, "چک", desc, ccy, amt, q.user_name, "cheque", q.uid);
        }
      }

      if (scoped) {
        const before = new Map<string, number>();
        for (const f of effects) if (f.date < start) before.set(f.ccy, (before.get(f.ccy) || 0) + f.inAmount - f.outAmount);
        opening = [...before.entries()].map(([currency, net]) => ({ currency, net }));
        // «کیش روز/ماه قبل» باید خودِ گردش همان دوره باشد، نه ماندهٔ تجمعی.
        const prevStart = scope === "month" ? monthRange(addDays(start, -1))[0] : addDays(start, -1);
        const prevEnd = scope === "month" ? monthRange(addDays(start, -1))[1] : addDays(start, -1);
        const prev = new Map<string, number>();
        for (const f of effects) {
          if (f.date >= prevStart && f.date <= prevEnd) prev.set(f.ccy, (prev.get(f.ccy) || 0) + f.inAmount - f.outAmount);
        }
        prior = [...prev.entries()].map(([currency, net]) => ({ currency, net }));
      }
      const inRange = (d: string) => !scoped || (String(d).slice(0, 10) >= start && String(d).slice(0, 10) <= end);
      const rangeFlows = cashFlows.filter((f) => inRange(f.date));
      cashFlows.length = 0; cashFlows.push(...rangeFlows);
      const rangeEffects = effects.filter((f) => inRange(f.date));
      effects.length = 0; effects.push(...rangeEffects);
    }
    cashFlows.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || String(b.time || "").localeCompare(String(a.time || "")));
    return { entries, cashRows: cashFlows, opening, effects, prior };
  }, [date, scope, revision, currencies.length, company.uid]);

  function setModeAndSave(v: RoznamchaFilter) {
    setMode(v);
    savePrefs({ roznamchaFilter: v });
  }

  function editCashRow(r: CashRow) {
    if (!r?.uid) return;
    navigate(`${CASH_EDIT_ROUTE[r.kind]}?edit=${encodeURIComponent(r.uid)}`);
  }

  async function removeCashRow() {
    if (!cashDeleting?.uid) return;
    try {
      await deleteByUid(CASH_MODULE[cashDeleting.kind], cashDeleting.uid);
      toast.push("قید نقدی و قیدهای استیتمنت آن حذف شد");
      setCashDeleting(null);
      reload();
      refresh();
    } catch (e: any) {
      toast.push(String(e?.message || e), "error");
    }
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
    for (const f of data?.effects || []) {
      const row = m.get(f.ccy);
      if (!row) continue;
      row.in += f.inAmount; row.out += f.outAmount;
    }
    for (const r of cashRows) {
      const row = m.get(r.ccy);
      if (row) row.count += 1;
    }
    return m;
  }, [cashRows, data?.opening, data?.effects, visibleCurrencies]);

  const priorTotals = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of data?.prior || []) m.set(p.currency, p.net);
    return m;
  }, [data?.prior]);

  const cashCards = visibleCurrencies.map((c: any) => {
    const v = cashTotals.get(String(c.uid)) || { open: 0, in: 0, out: 0, count: 0 };
    const net = v.in - v.out;
    const prev = priorTotals.get(String(c.uid)) || 0;
    return {
      ...c, open: v.open, in: v.in, out: v.out, close: v.open + v.in - v.out,
      stockOpen: v.open, stockClose: v.open + v.in - v.out,
      net, prev, diff: net - prev, count: v.count,
    };
  });

  const cashCurrencyFiltered = cashCcy === "all" ? cashRows : cashRows.filter((r) => r.ccy === cashCcy);
  const cashIn = cashCurrencyFiltered.filter((r) => r.inAmount > 0);
  const cashOut = cashCurrencyFiltered.filter((r) => r.outAmount > 0);
  const moduleFiltered = useMemo(() => entries.filter((e) => {
    if (mode === "cash" && !e.cash) return false;
    if (module && e.kind !== module) return false;
    if (onlyCcy && e.debitCcy !== onlyCcy && e.creditCcy !== onlyCcy) return false;
    if (!q.trim()) return true;
    const needle = q.toLowerCase();
    return `${e.description} ${e.debitAccount} ${e.creditAccount} ${e.module} ${e.user}`.toLowerCase().includes(needle);
  }), [entries, mode, module, onlyCcy, q]);

  const ledgerRows = moduleFiltered.slice((ledgerPage - 1) * pageSize, ledgerPage * pageSize);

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
  const desc = view === "cash" ? "آمد و رفت نقدی حساب شرکت بر اساس ارزهای نمایش‌داده‌شده؛ کیش هر روز = آمد منهای رفت همان روز"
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
          cards={cashCards} scope={scope} cashIn={cashIn} cashOut={cashOut}
          cashCcy={cashCcy} setCashCcy={setCashCcy} currencyCols={visibleCurrencies}
          cashTotals={cashTotals} dateIsToday={scope === "day" && date === todaySql()}
          pageSize={pageSize} onPageSize={(n) => { setPageSize(n); }}
          onEdit={editCashRow} onDelete={setCashDeleting}
          onLedger={() => company.uid && navigate(`/customers/${company.uid}`)}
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
              <Pagination page={ledgerPage} pages={Math.max(1, Math.ceil(moduleFiltered.length / pageSize))}
                total={moduleFiltered.length} onPage={setLedgerPage} label="ردیف"
                pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setLedgerPage(1); }} />
            </>
          ) : <Empty title="در این بازه معامله‌ای پیدا نشد" desc="بازه یا فیلتر را تغییر دهید" />}
        </div>
      ) : (
        <DailyClose
          cards={cashCards} scope={scope} moduleSummary={moduleSummary}
          entries={entries} cname={cname} csym={csym}
          pageSize={pageSize} onPageSize={(n) => { setPageSize(n); }}
        />
      )}
      <Confirm open={!!cashDeleting} onClose={() => setCashDeleting(null)} onConfirm={removeCashRow}
        title="حذف قید نقدی"
        text={<>آیا قید <b>{cashDeleting?.description || cashDeleting?.module}</b> با مبلغ <b dir="ltr">{cashDeleting ? fmt(cashDeleting.outAmount || cashDeleting.inAmount) : ""}</b> حذف شود؟ قیدهای استیتمنت مرتبط نیز حذف می‌شوند.</>} />
    </>
  );
}

function CashBook({
  cards, scope, cashIn, cashOut, cashCcy, setCashCcy, currencyCols, cashTotals, dateIsToday, onLedger, pageSize, onPageSize, onEdit, onDelete,
}: {
  cards: any[]; scope: Scope; cashIn: CashRow[]; cashOut: CashRow[];
  cashCcy: string; setCashCcy: (v: string) => void; currencyCols: any[];
  cashTotals: Map<string, { open: number; in: number; out: number; count: number }>;
  dateIsToday: boolean; onLedger: () => void; pageSize: number; onPageSize: (n: number) => void;
  onEdit: (r: CashRow) => void; onDelete: (r: CashRow) => void;
}) {
  const before = scope === "day" ? (dateIsToday ? "کیش دیروز" : "کیش روز قبل")
    : scope === "month" ? "کیش ماه قبل" : "کیش دورهٔ قبل";
  const after = scope === "day" ? (dateIsToday ? "کیش امروز" : "کیش این روز")
    : scope === "month" ? "کیش این ماه" : "کیش کل دوره";
  return (
    <div className="roz-cashbook">
      <div className="roz-cash-cards">
        {cards.length ? cards.map((c) => (
          <div className="card roz-cash-card" key={c.uid}>
            <div className="roz-cash-card-head">
              <div><span className="roz-cash-ccy">{c.name}</span><small>{c.symbol || c.name}</small></div>
              <span className={`chip ${c.diff >= 0 ? "green" : "red"}`}>{c.diff >= 0 ? "بیشتر" : "کمتر"} از قبل {fmt(Math.abs(c.diff))}</span>
            </div>
            <div className="roz-cash-big" dir="ltr">{fmt(c.net)} <small>{c.symbol || ""}</small></div>
            <div className="roz-cash-mini">
              <div><span>{before}</span><b dir="ltr">{fmt(c.prev)}</b></div>
              <div><span>{after}</span><b dir="ltr">{fmt(c.net)}</b></div>
              <div><span>تفاوت با قبل</span><b dir="ltr" className={c.diff >= 0 ? "pos" : "neg"}>{c.diff >= 0 ? "+" : "−"}{fmt(Math.abs(c.diff))}</b></div>
            </div>
            <div className="roz-cash-foot">
              <span>آمد <b dir="ltr">{fmt(c.in)}</b></span>
              <span>رفت <b dir="ltr">{fmt(c.out)}</b></span>
              <span>موجودی تا این روز <b dir="ltr">{fmt(c.stockClose)}</b></span>
              <span>{c.count.toLocaleString("fa-AF")} قید</span>
            </div>
          </div>
        )) : <div className="card"><Empty title="ارزی برای نمایش در روزنامچه انتخاب نشده است" desc="از صفحهٔ اسعار، ستون «نمایش در روزنامچه» را تنظیم کنید" /></div>}
      </div>

      <div className="roz-cash-tabs">
        <button type="button" className={cashCcy === "all" ? "active" : ""} onClick={() => setCashCcy("all")}>همه ارزها</button>
        {currencyCols.map((c: any) => (
          <button key={c.uid} type="button" className={cashCcy === c.uid ? "active" : ""} onClick={() => setCashCcy(c.uid)}>
            {c.name}
            <span>{cashTotals.get(String(c.uid)) ? fmt((cashTotals.get(String(c.uid))!.in - cashTotals.get(String(c.uid))!.out)) : "۰"}</span>
          </button>
        ))}
      </div>

      <div className="roz-cash-split">
        <CashTable kind="in" rows={cashIn} currencyCols={currencyCols} onLedger={onLedger} resetKey={cashCcy} pageSize={pageSize} onPageSize={onPageSize} onEdit={onEdit} onDelete={onDelete} />
        <CashTable kind="out" rows={cashOut} currencyCols={currencyCols} onLedger={onLedger} resetKey={cashCcy} pageSize={pageSize} onPageSize={onPageSize} onEdit={onEdit} onDelete={onDelete} />
      </div>
    </div>
  );
}

function CashTable({ kind, rows, currencyCols, onLedger, resetKey, pageSize, onPageSize, onEdit, onDelete }: {
  kind: "in" | "out"; rows: CashRow[]; currencyCols: any[]; onLedger: () => void; resetKey: string;
  pageSize: number; onPageSize: (n: number) => void;
  onEdit: (r: CashRow) => void; onDelete: (r: CashRow) => void;
}) {
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages);
  const visible = rows.slice((current - 1) * pageSize, current * pageSize);
  useEffect(() => { setPage(1); }, [rows.length, pageSize, resetKey]);
  const amountOf = (r: CashRow) => kind === "in" ? r.inAmount : r.outAmount;
  const ccyOf = (uid: string) => currencyCols.find((c: any) => String(c.uid) === String(uid));
  const totals = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(String(r.ccy), (m.get(String(r.ccy)) || 0) + amountOf(r));
    return [...m.entries()];
  }, [rows, kind]);
  const isIn = kind === "in";
  return (
    <div className={`card roz-panel ${kind}`}>
      <div className="card-head">
        <div>
          <h3>{isIn ? <ArrowDownLeft size={16} /> : <ArrowUpRight size={16} />} {isIn ? "آمد" : "رفت"}</h3>
          <div className="sub">{isIn ? "پول وارد شده به صندوق / حساب شرکت" : "پول خارج شده از صندوق / حساب شرکت"}</div>
        </div>
        <span className={`chip ${isIn ? "green" : "red"}`}>{rows.length.toLocaleString("fa-AF")} قید</span>
      </div>
      <div className="table-wrap roz-cash-table-wrap">
        <table className="tbl roz-cash-tbl">
          <thead>
            <tr>
              <th style={{ width: 26 }}>#</th>
              <th style={{ width: 72 }}>تاریخ</th>
              <th>تفصیلات</th>
              <th className="ltr" style={{ width: 84 }}>مبلغ</th>
              <th style={{ width: 52 }}>ارز</th>
              <th style={{ width: 64 }}>توسط</th>
              <th style={{ width: 90 }}>عملیات</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r, i) => (
              <tr key={r.key}>
                <td style={{ fontSize: 10, color: "var(--muted-2)" }}>{(current - 1) * pageSize + i + 1}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  <DateText value={r.date} />
                  <small className="roz-row-time">{formatCalendarTime(r.time)}</small>
                </td>
                <td className="roz-cash-detail" style={{ fontSize: 11 }} title={r.description || r.module || "قید نقدی"}>
                  <b style={{ fontWeight: 600 }}>{r.description || r.module || "قید نقدی"}</b>
                  {r.module && <small className="roz-row-module">{r.module}</small>}
                </td>
                <td className="ltr money" style={{ fontSize: 11, whiteSpace: "nowrap" }}>
                  <b className={isIn ? "pos" : "neg"}>{fmt(amountOf(r))}</b>
                </td>
                <td style={{ fontSize: 9.5, color: "var(--muted-2)", whiteSpace: "nowrap" }}>{ccyOf(r.ccy)?.symbol || ccyOf(r.ccy)?.name || "—"}</td>
                <td style={{ fontSize: 9.5, color: "var(--muted-2)", overflow: "hidden", textOverflow: "ellipsis" }} title={r.user || ""}>{r.user || "—"}</td>
                <td>
                  <div className="roz-cash-actions">
                    <button type="button" className="act act-view" title="دفتر حساب شرکت" onClick={onLedger}><BookOpen size={12} /></button>
                    <button type="button" className="act act-view" title="ویرایش همین قید" onClick={() => onEdit(r)}><Pencil size={12} /></button>
                    <button type="button" className="act danger" title="حذف همین قید" onClick={() => onDelete(r)}><Trash2 size={12} /></button>
                  </div>
                </td>
              </tr>
            ))}
            {!visible.length && (
              <tr><td colSpan={7}><div className="roz-cash-empty">{isIn ? "آمدی ثبت نشده است" : "رفتی ثبت نشده است"}</div></td></tr>
            )}
          </tbody>
          <tfoot>
            <tr className={isIn ? "tot-in" : "tot-out"}>
              <td colSpan={3} style={{ fontWeight: 900 }}>جمع</td>
              <td colSpan={2} className="ltr" style={{ fontWeight: 900 }}>
                <div className="roz-cash-totals">
                  {totals.length ? totals.map(([ccy, v]) => (
                    <span key={ccy}>{fmt(v)} <small>{ccyOf(ccy)?.symbol || ccyOf(ccy)?.name || ""}</small></span>
                  )) : <span>۰</span>}
                </div>
              </td>
              <td colSpan={2} />
            </tr>
          </tfoot>
        </table>
      </div>
      <Pagination page={current} pages={pages} total={rows.length} onPage={setPage}
        label={isIn ? "آمد" : "رفت"} pageSize={pageSize} onPageSize={(n) => { onPageSize(n); setPage(1); }} />
    </div>
  );
}

function DailyClose({ cards, scope, moduleSummary, entries, cname, csym, pageSize, onPageSize }: {
  cards: any[]; scope: Scope; moduleSummary: Array<{ module: ModuleKind; ccy: string; count: number; debit: number; credit: number }>;
  entries: Entry[]; cname: (u: string) => string; csym: (u: string) => string;
  pageSize: number; onPageSize: (n: number) => void;
}) {
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(moduleSummary.length / pageSize));
  const current = Math.min(page, pages);
  const visible = moduleSummary.slice((current - 1) * pageSize, current * pageSize);
  useEffect(() => { setPage(1); }, [moduleSummary.length, pageSize]);
  const before = scope === "day" ? "موجودی کیش دیروز" : "موجودی کیش آغاز دوره";
  const after = scope === "day" ? "موجودی کیش امروز" : "موجودی کیش پایان دوره";
  return (
    <div className="roz-daily">
      <div className="roz-cash-cards">
        {cards.map((c) => (
          <div className="card roz-cash-card" key={c.uid}>
            <div className="roz-cash-card-head"><div><span className="roz-cash-ccy">{c.name}</span><small>{c.symbol || c.name}</small></div></div>
            <div className="roz-cash-big" dir="ltr">{fmt(c.stockClose ?? c.close)} <small>{c.symbol || ""}</small></div>
            <div className="roz-cash-mini">
              <div><span>{before}</span><b dir="ltr">{fmt(c.stockOpen ?? c.open)}</b></div>
              <div><span>{after}</span><b dir="ltr">{fmt(c.stockClose ?? c.close)}</b></div>
              <div><span>تفاوت موجودی</span><b dir="ltr" className={(c.stockClose - c.stockOpen) >= 0 ? "pos" : "neg"}>{(c.stockClose - c.stockOpen) >= 0 ? "+" : "−"}{fmt(Math.abs(c.stockClose - c.stockOpen))}</b></div>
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
                {visible.map((r) => (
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
        <Pagination page={current} pages={pages} total={moduleSummary.length} onPage={setPage}
          label="ردیف" pageSize={pageSize} onPageSize={(n) => { onPageSize(n); setPage(1); }} />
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
