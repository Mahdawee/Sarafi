import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowDownLeft, ArrowUpRight, BookOpen, CalendarDays, ChefHat, Pencil, Printer, Scale, Trash2, Wallet, X,
} from "lucide-react";
import { useApp } from "../state/app";
import { t } from "../i18n/runtime";
import { useAsync, useDebounced, useTablePageSize } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { all } from "../db/database";
import { isRecHawalaCash, isRecHawalaPassedToCustomer, receivedCashHawalas } from "../db/queries";
import { Confirm, DatePicker, DateText, Empty, ErrorBox, Loading, PageHead, Pagination, SearchInput, useToast } from "../components/ui";
import { fmt, num } from "../lib/format";
import { matchesSearch } from "../lib/search";
import { todaySql } from "../db/util";
import { printPage } from "../lib/print";
import { deleteByUid } from "../db/accounting";
import { addDays, formatCalendarTime, monthRange, toJalaliLong } from "../lib/jalali";
import { getPrefs, isCurrencyHidden, savePrefs, type RoznamchaFilter } from "../lib/prefs";
import { ColumnHider, ColumnMenu, useColumnVisibility } from "../components/DataTools";
import {
  receivedCashCommission, receivedCashDebitCommission, sentCashCommission, sentCashDebitCommission,
} from "../lib/hawala";

type View = "cash" | "ledger" | "daily";
type ModuleKind = "journal" | "sent" | "received" | "exchange" | "expense" | "cheque";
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
  /** ردیف کمیشن که به سطر حوالهٔ بالایی چسبیده است */
  attached?: boolean;
  parentKey?: string;
}

const CASH_MODULE: Record<ModuleKind, string> = {
  journal: "Journal", sent: "Sent Hawala", received: "Rec Hawala", exchange: "Exchange",
  expense: "Expense", cheque: "Cheque",
};
const CASH_EDIT_ROUTE: Record<ModuleKind, string> = {
  journal: "/journal", sent: "/sent", received: "/received", exchange: "/exchange",
  expense: "/expenses", cheque: "/cheques",
};

const MODULE_LABEL: Record<ModuleKind, string> = {
  journal: "ژورنال",
  sent: "حوالهٔ ارسالی",
  received: "حوالهٔ دریافتی",
  exchange: "تبادله",
  expense: "مصرف",
  cheque: "چک",
};

function moduleChip(kind: ModuleKind) {
  return kind === "journal" ? "blue" : kind === "sent" ? "violet" : kind === "received" ? "green"
    : kind === "exchange" ? "gold" : kind === "expense" ? "red" : "gray";
}

function viewFromParam(v: string | null): View {
  if (v === "ledger" || v === "single") return "ledger";
  if (v === "daily") return "daily";
  return "cash";
}

/** برچسب‌های کارت‌های موجودی بر اساس بازه؛ برای «همین روز» صریحاً دیروز/امروز. */
function cashPeriodLabels(scope: Scope, date: string) {
  if (scope === "day") {
    const today = date === todaySql();
    return today
      ? { open: "موجودی تا دیروز", in: "آمد امروز", out: "رفت امروز", close: "موجودی تا امروز", prior: "کیش دیروز" }
      : { open: "موجودی تا روز قبل", in: "آمد این روز", out: "رفت این روز", close: "موجودی تا این روز", prior: "کیش روز قبل" };
  }
  if (scope === "month") {
    return { open: "موجودی تا شروع ماه", in: "آمد این ماه", out: "رفت این ماه", close: "موجودی تا پایان ماه", prior: "کیش ماه قبل" };
  }
  return { open: "موجودی اول دوره", in: "آمد دوره", out: "رفت دوره", close: "موجودی آخر دوره", prior: "کیش دورهٔ قبل" };
}

export default function Roznamcha() {
  const { currencies, revision, company, refresh } = useApp();
  const toast = useToast();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // تبِ روزنامچه هم مثل بقیهٔ صفحه‌ها به یاد می‌ماند؛ پارامتر آدرس اولویت دارد.
  const [savedView, setSavedView] = usePageMemory<View>(
    "roznamcha.view",
    () => viewFromParam(params.get("view")),
    { reset: params.has("view") },
  );
  const view = viewFromParam(params.has("view") ? params.get("view") : savedView);
  const [date, setDate] = usePageMemory("roznamcha.date", () => todaySql());
  const [scope, setScope] = usePageMemory<Scope>("roznamcha.scope", "day");
  const [q, setQ] = usePageMemory("roznamcha.q", "");
  const dq = useDebounced(q, 120); // فیلتر روی متن نهایی، نه هر کلید تایپ
  const [mode, setMode] = usePageMemory<RoznamchaFilter>("roznamcha.mode", () => getPrefs().roznamchaFilter);
  const [module, setModule] = usePageMemory<string>("roznamcha.module", "");
  const [onlyCcy, setOnlyCcy] = usePageMemory("roznamcha.onlyCcy", "");
  const [cashCcy, setCashCcy] = usePageMemory("roznamcha.cashCcy", "all");
  const [cashDeleting, setCashDeleting] = useState<CashRow | null>(null);
  const [ledgerPage, setLedgerPage] = usePageMemory("roznamcha.ledgerPage", 1);
  const ledgerScope = useRef<HTMLDivElement>(null);
  const ledgerCols = useColumnVisibility("roznamcha-ledger");
  const [pageSize, setPageSize] = useTablePageSize();

  // تغییر تبِ نمایش، اسکوپ را روزانه می‌کند؛ ولی برگشت به همان صفحه نباید
  // فیلتر ذخیره‌شده را بازنویسی کند.
  const lastView = useRef(view);
  useEffect(() => {
    if (lastView.current === view) return;
    lastView.current = view;
    setScope("day");
    setLedgerPage(1);
  }, [view, setScope, setLedgerPage]);
  useEffect(() => { setSavedView(view); }, [view, setSavedView]);
  // اگر با لینک بدون پارامتر برگشتیم، همان تب ذخیره‌شده را در آدرس بازمی‌گردانیم
  // تا رفرش/بازکردن دوباره هم روی همان تب بماند.
  useEffect(() => {
    if (!params.has("view") && view !== "cash") navigate(`/roznamcha?view=${view}`, { replace: true });
  }, []);
  useEffect(() => { setLedgerPage(1); }, [dq, mode, module, onlyCcy, scope, date, pageSize]);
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

    const [journals, sent, rec, ex, exp, cheques] = await Promise.all([
      all<any>(`SELECT * FROM journal WHERE ${w("journal_date")} ORDER BY sorting_date_time, id`, dParams),
      all<any>(`SELECT * FROM sent_hawala WHERE ${w("hawala_date")} AND COALESCE(status,'passed')<>'cancelled' ORDER BY sorting_date_time, id`, dParams),
      all<any>(`SELECT * FROM recieved_hawala WHERE (${w("rec_hawala_date")} OR ${w("status_date")}) AND COALESCE(cancelled,'no')<>'yes' ORDER BY sorting_date_time, id`, scoped ? [...dParams, ...dParams] : []),
      all<any>(`SELECT * FROM exchange WHERE ${w("exchange_date")} ORDER BY sorting_date_time, id`, dParams),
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
      // حوالهٔ «نقده» همیشه در روزنامچه است، حتی اگر به حساب مشتری پاس شده باشد.
      // فقط حوالهٔ حسابیِ پاس‌شده به حساب مشتری، مثل انتقال، بیرون می‌ماند.
      if (isRecHawalaPassedToCustomer(h, company.uid)) continue;
      entries.push({
        key: "r" + h.uid, date: h.rec_hawala_date || h.status_date, time: h.sorting_date_time, module: "دریافتی",
        kind: "received", description: `حواله ${h.rec_hawala_num} — ${h.sender_name || ""} به ${h.reciever_name || ""}`,
        debitAccount: h.from_account_name || "", creditAccount: h.to_account_name || (h.status === "pending" ? t("در انتظار") : ""),
        debitCcy: h.send_currency, debitAmount: num(h.send_amount),
        creditCcy: h.rec_currency, creditAmount: h.status === "pending" ? 0 : num(h.rec_amount),
        user: h.user_name || "", cash: isRecHawalaCash(h), raw: h,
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
    // ژورنال (اثر نقدی هر سطر) + تبادلهٔ نقدی + حوالهٔ ارسالی نقد + حوالهٔ دریافتی نقد (بر اساس نوعیت) + مصارف.
    // جدول روزنامچه: هر سطر فقط یک طرف (آمد یا رفت)؛ کارت‌ها: مجموع اثر نقدی هر دو طرف.
    type Flow = { date: string; ccy: string; inAmount: number; outAmount: number };
    const cashFlows: CashRow[] = [];
    const effects: Flow[] = [];
    let opening: Array<{ currency: string; net: number }> = [];
    let prior: Array<{ currency: string; net: number }> = [];
    if (company.uid) {
      // نام کامل و کد حساب مشتری؛ نام از ستون‌های واقعی ساخته می‌شود (ستون name وجود ندارد).
      const custRows = await all<any>(`SELECT uid, account, firstname, lastname, business_name FROM customers`);
      const custMeta = new Map<string, { name: string; account: string }>(custRows.map((r: any) => [String(r.uid), {
        name: [r.firstname, r.lastname].map((x: any) => String(x || "").trim()).filter(Boolean).join(" ") || String(r.business_name || "").trim(),
        account: String(r.account ?? "").trim(),
      }]));
      const endCond = (col: string) => scoped ? `date(${col}) <= ?` : "1=1";
      const [allJournals, allExchanges, allSent, allRec, allExpenses, allCheques] = await Promise.all([
        all<any>(`SELECT * FROM journal WHERE ${endCond("journal_date")} ORDER BY journal_date, id`, scoped ? [end] : []),
        all<any>(`SELECT * FROM exchange WHERE ${endCond("exchange_date")} AND exchange_type='cash_exchange' ORDER BY exchange_date, id`, scoped ? [end] : []),
        all<any>(`SELECT * FROM sent_hawala WHERE ${endCond("hawala_date")} AND hawala_type='sent_hawala_cash' AND COALESCE(status,'passed')<>'cancelled' ORDER BY hawala_date, id`, scoped ? [end] : []),
        receivedCashHawalas(company.uid, scoped ? end : undefined),
        all<any>(`SELECT * FROM expenses WHERE ${endCond("expense_date")} ORDER BY expense_date, id`, scoped ? [end] : []),
        all<any>(`SELECT * FROM cheques WHERE ${endCond("cheque_date")} AND status='passed' ORDER BY cheque_date, id`, scoped ? [end] : []),
      ]);

      // برچسب مشتری: «نام کامل (حساب شماره)». حساب شرکت برچسب مشتری ندارد.
      const custLabel = (uid: unknown, fallback: unknown = "") => {
        const id = String(uid ?? "");
        if (!id || id === String(company.uid)) return "";
        const m = custMeta.get(id);
        const name = (m?.name || String(fallback ?? "")).trim();
        if (!name) return "";
        return m?.account ? `${name} (حساب ${m.account})` : name;
      };
      // تفصیل قید: «نوع · توضیح · مشتری: نام (حساب)»؛ اگر نام پیش‌تر در متن آمده باشد تکرار نمی‌شود.
      const withParty = (desc: string, parties: string[]) => {
        const list = [...new Set(parties.filter(Boolean))];
        if (!list.length || list.every((p) => desc.includes(p))) return desc;
        return `${desc} · ${list.length > 1 ? "مشتریان" : "مشتری"}: ${list.join(" / ")}`;
      };
      const addEffect = (date: string, ccy: any, inAmt: any, outAmt: any) => {
        const c = String(ccy || ""), i = num(inAmt), o = num(outAmt);
        if (!c || (!i && !o)) return;
        effects.push({ date, ccy: c, inAmount: i, outAmount: o });
      };
      const addRow = (kind: "in" | "out", date: string, time: string, module: string, description: string, ccy: any, amount: any, user: any, sourceKind: ModuleKind, sourceUid: string, opts: { attached?: boolean; parentKey?: string } = {}) => {
        const c = String(ccy || ""), a = num(amount);
        const key = `${module}-${sourceUid}-${date}-${time}-${cashFlows.length}`;
        if (!c || a <= 0) return key;
        cashFlows.push({
          key,
          date, time, module, kind: sourceKind, uid: sourceUid, description: description.trim(), ccy: c,
          inAmount: kind === "in" ? a : 0, outAmount: kind === "out" ? a : 0,
          user: String(user || ""), raw: null, attached: opts.attached, parentKey: opts.parentKey,
        });
        return key;
      };

      for (const j of allJournals) {
        const trans = String(j.transaction_type || "").toLowerCase() === "credit";
        const isExchange = String(j.journal_type) === "exchange";
        const isCompanyRow = String(j.account || "") === String(company.uid);
        const recCcy = j.recieved_currency, recAmt = j.recieved_amount;
        const paidCcy = j.paid_currency, paidAmt = j.paid_amount;
        const baseDesc = String(j.description || "").trim() || `${trans ? "رسید از" : "پرداخت به"} ${custLabel(j.account, j.account_name) || j.account_name || ""}`;
        const desc = isCompanyRow ? baseDesc : withParty(baseDesc, [custLabel(j.account, j.account_name)]);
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
          // تبادلهٔ حساب: یک ارز از مشتری گرفته و ارز دیگر به او داده می‌شود؛
          // هر دو طرف باید در گردش نقدی اثر بگذارند، نه فقط یک طرف.
          addEffect(d, paidCcy, paidAmt, 0);
          addEffect(d, recCcy, 0, recAmt);
          addRow("in", d, tm, "ژورنال", desc, paidCcy, paidAmt, j.user_name, "journal", j.uid);
        } else {
          addEffect(d, paidCcy, paidAmt, 0);
          addEffect(d, recCcy, 0, recAmt);
          addRow("out", d, tm, "ژورنال", desc, recCcy, recAmt, j.user_name, "journal", j.uid);
        }
      }

      for (const e of allExchanges) {
        const d = String(e.exchange_date || "").slice(0, 10);
        const tm = String(e.sorting_date_time || e.created_at || "");
        const base = String(e.description || "").trim();
        if (num(e.purchase_amount)) {
          const desc = withParty(`تبادله خرید (نقد)${base ? " — " + base : ""}`, [custLabel(e.purchase_account, e.purchase_account_name)]);
          addEffect(d, e.purchase_currency, e.purchase_amount, 0);
          addRow("in", d, tm, "تبادله", desc, e.purchase_currency, e.purchase_amount, e.user_name, "exchange", e.uid);
        }
        if (num(e.sale_amount)) {
          const desc = withParty(`تبادله فروش (نقد)${base ? " — " + base : ""}`, [custLabel(e.sale_account, e.sale_account_name)]);
          addEffect(d, e.sale_currency, 0, e.sale_amount);
          addRow("out", d, tm, "تبادله", desc, e.sale_currency, e.sale_amount, e.user_name, "exchange", e.uid);
        }
      }

      for (const h of allSent) {
        const d = String(h.hawala_date || "").slice(0, 10);
        const tm = String(h.sorting_date_time || h.created_at || "");
        const desc = withParty(`حواله ارسالی نقد #${h.hawala_num || ""} · ${h.sender_name || ""} → ${h.reciever_name || ""}${h.description ? " — " + h.description : ""}`.trim(), [custLabel(h.from_account, h.sender_name), custLabel(h.to_account, h.reciever_name)]);
        addEffect(d, h.send_currency, h.send_amount, 0);
        const mainKey = addRow("in", d, tm, "حوالهٔ ارسالی", desc, h.send_currency, h.send_amount, h.user_name, "sent", h.uid);
        // کمیشن رسیدِ حوالهٔ نقدی، مثل Mastersoft، ردیف جداگانه و چسبیده به همان حواله است.
        const com = sentCashCommission(h);
        if (com) {
          addEffect(d, com.ccy, com.amount, 0);
          addRow("in", d, tm, "", com.description, com.ccy, com.amount, h.user_name, "sent", h.uid, { attached: true, parentKey: mainKey });
        }
        const debitCom = sentCashDebitCommission(h);
        if (debitCom) {
          addEffect(d, debitCom.ccy, 0, debitCom.amount);
          addRow("out", d, tm, "", debitCom.description, debitCom.ccy, debitCom.amount, h.user_name, "sent", h.uid);
        }
      }

      for (const h of allRec) {
        const d = String(h.status_date || h.rec_hawala_date || "").slice(0, 10);
        const tm = String(h.sorting_date_time || h.created_at || "");
        const desc = withParty(`حواله دریافتی نقد #${h.rec_hawala_num || ""} · ${h.sender_name || ""} → ${h.reciever_name || ""}${h.description ? " — " + h.description : ""}`.trim(), [custLabel(h.from_account, h.sender_name), custLabel(h.to_account, h.reciever_name)]);
        // پرداخت نقدی به مشتری در ارز و مبلغ «دریافتی» است، نه ارسال؛ در حوالهٔ
        // تبادله‌ای این دو متفاوت‌اند و قبلاً کیش اشتباه محاسبه می‌شد.
        const recCcy = h.rec_currency || h.send_currency;
        const recAmt = num(h.rec_amount) || num(h.send_amount);
        addEffect(d, recCcy, 0, recAmt);
        const mainKey = addRow("out", d, tm, "حوالهٔ دریافتی", desc, recCcy, recAmt, h.user_name, "received", h.uid);
        const recCom = receivedCashCommission(h);
        if (recCom) {
          addEffect(d, recCom.ccy, recCom.amount, 0);
          addRow("in", d, tm, "", recCom.description, recCom.ccy, recCom.amount, h.user_name, "received", h.uid);
        }
        const recDebitCom = receivedCashDebitCommission(h);
        if (recDebitCom) {
          addEffect(d, recDebitCom.ccy, 0, recDebitCom.amount);
          addRow("out", d, tm, "", recDebitCom.description, recDebitCom.ccy, recDebitCom.amount, h.user_name, "received", h.uid, { attached: true, parentKey: mainKey });
        }
        const passCom = num(h.pass_commission);
        const passComCcy = String(h.pass_commission_currency || "");
        if (passCom > 0 && passComCcy) {
          addEffect(d, passComCcy, passCom, 0);
          addRow("in", d, tm, "", `کمیشن پاس${h.rec_hawala_num ? ` ${h.rec_hawala_num}` : ""}`, passComCcy, passCom, h.user_name, "received", h.uid);
        }
      }

      for (const e of allExpenses) {
        const d = String(e.expense_date || "").slice(0, 10);
        const tm = String(e.sorting_date_time || e.created_at || "");
        const desc = `مصرف: ${e.expense_title || ""} (${e.expense_category_name || e.expense_category || ""}) ${e.description || ""}`.trim();
        const isIncome = String(e.expense_type || "").toLowerCase() === "income";
        // مصرف تبادله‌ای فقط با ارز/مبلغ دوم قید می‌شود؛ اگر هر دو طرف را
        // اینجا بیاوریم، یک مصرف دوبار از کیش کم می‌شود.
        const isExchangeExpense = String(e.expense_type || "").toLowerCase() === "exchange_expense";
        const parts = isExchangeExpense && e.expense_currency_2 && num(e.expense_amount_2)
          ? [[e.expense_currency_2, e.expense_amount_2]]
          : [[e.expense_currency_1, e.expense_amount_1]];
        for (const part of parts as any[]) {
          if (!part[0] || !num(part[1])) continue;
          addEffect(d, part[0], isIncome ? part[1] : 0, isIncome ? 0 : part[1]);
          addRow(isIncome ? "in" : "out", d, tm, "مصرف", desc, part[0], part[1], e.user_name, "expense", e.uid);
        }
      }

      // انتقالات (transactions) عمداً در روزنامچه نیستند: انتقال بین دو حساب است،
      // حتی اگر یک طرفش حساب شرکت باشد، عملیهٔ نقدی و اثر کیش ندارد.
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

  // فیلترهای مشترک هر سه بخش روزنامچه: جستجو + ماژول + ارز.
  // در «دخل و کیش» ارز از نوار ارزها انتخاب می‌شود و در دو بخش دیگر از همین select.
  const cashFiltered = useMemo(() => {
    const hasSearch = !!dq.trim();
    const match = (r: CashRow) => {
      if (module && r.kind !== module) return false;
      if (!hasSearch) return true;
      const c = cmap.get(String(r.ccy));
      return matchesSearch([
        r.description, r.module, r.user, r.date, r.time, c?.name, c?.symbol,
        fmt(r.inAmount), fmt(r.outAmount), r.inAmount, r.outAmount,
        ...(r.raw ? Object.values(r.raw) : []),
      ], dq);
    };
    if (!hasSearch && !module) return cashRows;
    const matched = cashRows.filter(match);
    if (!matched.length) return [];
    // قید کمیشن باید همراه حوالهٔ والدش بماند و اگر خودش پیدا شد، والدش هم نمایش داده شود.
    const keep = new Set(matched.map((r) => r.key));
    const matchedParents = new Set(matched.filter((r) => !r.attached).map((r) => r.key));
    for (const r of matched) if (r.attached && r.parentKey) keep.add(r.parentKey);
    for (const r of cashRows) if (r.attached && r.parentKey && matchedParents.has(r.parentKey)) keep.add(r.key);
    return cashRows.filter((r) => keep.has(r.key));
  }, [cashRows, module, dq, cmap]);

  const cashCurrencyFiltered = cashCcy === "all" ? cashFiltered : cashFiltered.filter((r) => r.ccy === cashCcy);
  const cashIn = cashCurrencyFiltered.filter((r) => r.inAmount > 0);
  const cashOut = cashCurrencyFiltered.filter((r) => r.outAmount > 0);

  const periodEntries = useMemo(() => {
    return entries.filter((e) => {
      if (module && e.kind !== module) return false;
      if (onlyCcy && e.debitCcy !== onlyCcy && e.creditCcy !== onlyCcy) return false;
      return matchesSearch([
        e.description, e.debitAccount, e.creditAccount, e.module, e.user, e.date,
        e.debitCcy, e.creditCcy, e.cash ? "نقد" : "",
        csym(e.debitCcy), csym(e.creditCcy), fmt(e.debitAmount), fmt(e.creditAmount),
        e.debitAmount, e.creditAmount,
        ...(e.raw ? Object.values(e.raw) : []),
      ], dq);
    });
  }, [entries, module, onlyCcy, dq, cmap]);

  const moduleFiltered = useMemo(
    () => mode === "cash" ? periodEntries.filter((e) => e.cash) : periodEntries,
    [periodEntries, mode]
  );

  const ledgerRows = moduleFiltered.slice((ledgerPage - 1) * pageSize, ledgerPage * pageSize);

  const hasFilters = !!q.trim() || !!module || (view === "cash" ? cashCcy !== "all" : !!onlyCcy);
  const clearFilters = () => {
    setQ(""); setModule(""); setOnlyCcy(""); setCashCcy("all"); setLedgerPage(1);
  };

  const moduleSummary = useMemo(() => {
    const m = new Map<string, { module: ModuleKind; ccy: string; count: number; debit: number; credit: number }>();
    for (const e of periodEntries) {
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
  }, [periodEntries, visibleCurrencies]);

  const title = view === "cash" ? "روزنامچه ۱ — دخل و کیش"
    : view === "ledger" ? "روزنامچه ۲ — دفتر معاملات" : "روزنامچه ۳ — بستن روز";
  const desc = view === "cash" ? "آمد و رفت نقدی حساب شرکت بر اساس ارزهای نمایش‌داده‌شده؛ کیش هر روز = آمد منهای رفت همان روز"
    : view === "ledger" ? "همهٔ معاملات روزنامه با فیلتر همه یا فقط نقد" : "خلاصهٔ بستن روز، تفاوت دخل و جمع ماژول‌ها";

  return (
    <>
      <PageHead title={title} desc={desc}
        actions={<>
          <button className="btn" onClick={() => printPage()}><Printer size={15} /> چاپ</button>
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
          {view === "ledger" && (
            <div className="roz-mode" role="group" aria-label="همه معاملات یا فقط نقد">
              <button type="button" className={mode === "all" ? "active" : ""}
                onClick={() => setModeAndSave("all")}>
                همه معاملات
              </button>
              <button type="button" className={mode === "cash" ? "active" : ""}
                onClick={() => setModeAndSave("cash")}>
                فقط نقدها
              </button>
            </div>
          )}
          <select className="select" value={module} onChange={(e) => setModule(e.target.value)} style={{ width: 145 }} aria-label="فیلتر ماژول">
            <option value="">همه ماژول‌ها</option>
            {Object.entries(MODULE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          {view !== "cash" && (
            <select className="select" value={onlyCcy} onChange={(e) => setOnlyCcy(e.target.value)} style={{ width: 130 }} aria-label="فیلتر ارز">
              <option value="">همه ارزها</option>
              {visibleCurrencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
            </select>
          )}
          <SearchInput value={q} onChange={setQ} placeholder="جستجو در شرح، حساب یا کاربر…"
            style={{ flex: "1 1 220px", minWidth: 190, maxWidth: 340 }} />
          {hasFilters && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={clearFilters} title="پاک کردن همه فیلترها">
              <X size={13} /> پاک کردن
            </button>
          )}
        </div>
      </div>

      {error && <ErrorBox error={error} onRetry={reload} />}
      {loading && !data ? <Loading /> : view === "cash" ? (
        <CashBook
          cards={cashCards} cashIn={cashIn} cashOut={cashOut} scope={scope} date={date}
          cashCcy={cashCcy} setCashCcy={setCashCcy} currencyCols={visibleCurrencies}
          cashTotals={cashTotals} filterKey={`${cashCcy}|${dq}|${module}|${date}|${scope}`} filtered={hasFilters}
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
            <span style={{ marginInlineStart: "auto" }}>
              <ColumnMenu labels={["تاریخ", "ساعت", "ماژول", "شرح", "از / به حساب", "بنام", "جمع", "کاربر"]}
                hidden={ledgerCols.hidden} onToggle={ledgerCols.toggle} onReset={ledgerCols.reset}
                widths={ledgerCols.widths} onWidth={ledgerCols.setWidth} onResetWidths={ledgerCols.resetWidths} />
            </span>
          </div>
          {moduleFiltered.length ? (
            <>
              <div className="table-wrap" ref={ledgerScope}>
                <ColumnHider scopeRef={ledgerScope} hidden={ledgerCols.hidden} widths={ledgerCols.widths} />
                <table className="tbl tbl-roz">
                  <thead>
                    <tr>
                      <th>تاریخ</th>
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
                        <td><DateText value={e.date} /></td>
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
          cards={cashCards} moduleSummary={moduleSummary} scope={scope} date={date}
          entries={periodEntries} cname={cname} csym={csym} filterKey={`${dq}|${module}|${onlyCcy}|${date}|${scope}`}
          pageSize={pageSize} onPageSize={(n) => { setPageSize(n); }}
        />
      )}
      <Confirm open={!!cashDeleting} onClose={() => setCashDeleting(null)} onConfirm={removeCashRow}
        title="حذف قید نقدی"
        text={<>آیا قید <b>{cashDeleting?.description || cashDeleting?.module}</b> با مبلغ <b dir="ltr">{cashDeleting ? fmt(cashDeleting.outAmount || cashDeleting.inAmount) : ""}</b> حذف شود؟ قیدهای استیتمنت مرتبط نیز حذف می‌شوند.</>} />
    </>
  );
}

export function CashCards({ cards, scope = "day", date = "" }: { cards: any[]; scope?: Scope; date?: string }) {
  const labels = cashPeriodLabels(scope, date);
  return (
    <div className="roz-cash-cards">
      {cards.length ? cards.map((c) => {
        const opening = Math.round(num(c.stockOpen ?? c.open ?? 0));
        const closing = Math.round(num(c.stockClose ?? c.close ?? 0));
        const incoming = num(c.in ?? 0);
        const outgoing = num(c.out ?? 0);
        const prior = num(c.prev ?? 0);
        return (
          <div className="card roz-cash-card" key={c.uid}>
            <div className="roz-cash-card-head">
              <div><span className="roz-cash-ccy">{c.name}</span><small>{c.symbol || c.name}</small></div>
            </div>
            <span className="roz-cash-stock-label">{t(labels.close)}</span>
            <div className="roz-cash-big" dir="ltr">{fmt(closing)} <small>{c.symbol || ""}</small></div>
            <div className="roz-cash-mini three">
              <div><span title={t(labels.open)}>{t(labels.open)}</span><b dir="ltr">{fmt(opening)}</b></div>
              <div><span>{t(labels.in)}</span><b dir="ltr" className="pos">{fmt(incoming)}</b></div>
              <div><span>{t(labels.out)}</span><b dir="ltr" className="neg">{fmt(outgoing)}</b></div>
            </div>
            {scope !== "all" && (
              <div className="roz-cash-foot">
                <span title={`${t(labels.prior)} = ${t("آمد")} − ${t("رفت")}`}>
                  {t(labels.prior)}: <b dir="ltr" className={prior > 0 ? "pos" : prior < 0 ? "neg" : ""}>{fmt(prior)}</b>
                </span>
                <span>
                  {t("خالص این بازه")}: <b dir="ltr" className={incoming - outgoing >= 0 ? "pos" : "neg"}>{fmt(incoming - outgoing)}</b>
                </span>
              </div>
            )}
          </div>
        );
      }) : <div className="card"><Empty title="ارزی برای نمایش در روزنامچه انتخاب نشده است" desc="از صفحهٔ اسعار، ستون «نمایش در روزنامچه» را تنظیم کنید" /></div>}
    </div>
  );
}

function CashBook({
  cards, cashIn, cashOut, scope, date, cashCcy, setCashCcy, currencyCols, cashTotals, filterKey, filtered, onLedger, pageSize, onPageSize, onEdit, onDelete,
}: {
  cards: any[]; cashIn: CashRow[]; cashOut: CashRow[]; scope: Scope; date: string;
  cashCcy: string; setCashCcy: (v: string) => void; currencyCols: any[];
  cashTotals: Map<string, { open: number; in: number; out: number; count: number }>;
  filterKey: string; filtered: boolean;
  onLedger: () => void; pageSize: number; onPageSize: (n: number) => void;
  onEdit: (r: CashRow) => void; onDelete: (r: CashRow) => void;
}) {
  const columns = useColumnVisibility("roznamcha-cash");
  const labels = ["#", "تاریخ", "تفصیلات", ...currencyCols.map((c: any) => c.name), "عملیات"];
  return (
    <div className="roz-cashbook">
      <CashCards cards={cards} scope={scope} date={date} />

      <div className="roz-cash-toolbar">
        <div className="roz-cash-tabs">
          <button type="button" className={cashCcy === "all" ? "active" : ""} onClick={() => setCashCcy("all")}>همه ارزها</button>
          {currencyCols.map((c: any) => (
            <button key={c.uid} type="button" className={cashCcy === c.uid ? "active" : ""} onClick={() => setCashCcy(c.uid)}>
              {c.name}
              <span>{cashTotals.get(String(c.uid)) ? fmt((cashTotals.get(String(c.uid))!.in - cashTotals.get(String(c.uid))!.out)) : "۰"}</span>
            </button>
          ))}
        </div>
        <span className="chip blue">{(cashIn.length + cashOut.length).toLocaleString("fa-AF")} قید</span>
        <ColumnMenu labels={labels} hidden={columns.hidden} onToggle={columns.toggle} onReset={columns.reset}
          widths={columns.widths} onWidth={columns.setWidth} onResetWidths={columns.resetWidths} />
      </div>

      <div className="roz-cash-split">
        <CashTable kind="in" rows={cashIn} currencyCols={currencyCols} activeCcy={cashCcy} onLedger={onLedger} resetKey={filterKey} pageSize={pageSize} onPageSize={onPageSize} onEdit={onEdit} onDelete={onDelete} hidden={columns.hidden} widths={columns.widths} filtered={filtered} />
        <CashTable kind="out" rows={cashOut} currencyCols={currencyCols} activeCcy={cashCcy} onLedger={onLedger} resetKey={filterKey} pageSize={pageSize} onPageSize={onPageSize} onEdit={onEdit} onDelete={onDelete} hidden={columns.hidden} widths={columns.widths} filtered={filtered} />
      </div>
    </div>
  );
}

export function CashTable({ kind, rows, currencyCols, activeCcy, onLedger, resetKey, pageSize, onPageSize, onEdit, onDelete, hidden = [], widths = {}, filtered = false }: {
  kind: "in" | "out"; rows: CashRow[]; currencyCols: any[]; activeCcy: string; onLedger: () => void; resetKey: string;
  pageSize: number; onPageSize: (n: number) => void;
  onEdit: (r: CashRow) => void; onDelete: (r: CashRow) => void;
  hidden?: number[]; widths?: Record<string, number>; filtered?: boolean;
}) {
  const [page, setPage] = useState(1);
  // سطر حواله و سطر کمیشنِ چسبیده به آن هرگز بین دو صفحه جدا نمی‌شوند.
  const groups = useMemo(() => {
    const out: CashRow[][] = [];
    for (const r of rows) {
      const last = out[out.length - 1];
      if (r.attached && r.parentKey && last?.some((x) => x.key === r.parentKey)) { last.push(r); continue; }
      out.push([r]);
    }
    return out;
  }, [rows]);
  const pageGroups = useMemo(() => {
    const out: CashRow[][] = [];
    let cur: CashRow[] = [];
    for (const g of groups) {
      if (cur.length && cur.length + g.length > pageSize) { out.push(cur); cur = []; }
      cur.push(...g);
    }
    if (cur.length) out.push(cur);
    if (!out.length) out.push([]);
    return out;
  }, [groups, pageSize]);
  const pages = Math.max(1, pageGroups.length);
  const current = Math.min(page, pages);
  const visible = pageGroups[current - 1] || [];
  const rowNo = useMemo(() => new Map(rows.map((r, i) => [r.key, i + 1])), [rows]);
  const parentKeys = useMemo(() => new Set(rows.filter((r) => r.attached && r.parentKey).map((r) => r.parentKey!)), [rows]);
  useEffect(() => { setPage(1); }, [rows.length, pageSize, resetKey]);
  const amountOf = (r: CashRow) => kind === "in" ? r.inAmount : r.outAmount;
  const totals = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(String(r.ccy), (m.get(String(r.ccy)) || 0) + amountOf(r));
    return m;
  }, [rows, kind]);
  const isIn = kind === "in";
  const actionIndex = 3 + currencyCols.length;
  const show = (i: number) => !hidden.includes(i);
  const widthOf = (i: number) => {
    const custom = Number(widths[String(i)] || 0);
    if (custom) return i === actionIndex ? Math.max(84, custom) : custom;
    if (i === 0) return 26;
    if (i === 1) return 108;
    if (i === 2) return 150;
    if (i === actionIndex) return 96;
    return 78;
  };
  const visibleIndexes = Array.from({ length: actionIndex + 1 }, (_, i) => i).filter(show);
  const colCount = Math.max(1, visibleIndexes.length);
  const minWidth = visibleIndexes.reduce((sum, i) => sum + widthOf(i), 0);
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
        <table className="tbl roz-cash-tbl" style={{ minWidth }} data-col-managed="1">
          <colgroup>
            {visibleIndexes.map((i) => (
              <col key={i} style={i === 2 && !widths[String(i)] ? undefined : { width: widthOf(i) }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {show(0) && <th>#</th>}
              {show(1) && <th>تاریخ</th>}
              {show(2) && <th>تفصیلات</th>}
              {currencyCols.map((c: any, j) => show(3 + j) ? (
                <th key={c.uid} className={`roz-ccy-col${String(activeCcy) === String(c.uid) ? " active" : ""}`} title={c.name}>
                  <span>{c.symbol || c.name}</span>
                  {c.symbol && c.name && c.symbol !== c.name ? <small>{c.name}</small> : null}
                </th>
              ) : null)}
              {show(actionIndex) && <th className="roz-cash-op" style={{ width: widthOf(actionIndex), minWidth: widthOf(actionIndex) }}>عملیات</th>}
            </tr>
          </thead>
          <tbody>
            {visible.map((r, i) => (
              <tr key={r.key} className={r.attached ? "roz-cash-child" : parentKeys.has(r.key) ? "roz-cash-parent" : undefined}>
                {show(0) && <td style={{ fontSize: 10, color: "var(--muted-2)" }}>{rowNo.get(r.key) ?? i + 1}</td>}
                {show(1) && (
                  <td className="roz-cash-when">
                    <DateText value={r.date} />
                    <small className="roz-row-time">{formatCalendarTime(r.time)}</small>
                  </td>
                )}
                {show(2) && (
                  <td className="roz-cash-detail" style={{ fontSize: 11 }} title={r.description || r.module || "قید نقدی"}>
                    <b style={{ fontWeight: 600 }}>
                      {r.attached && <span className="roz-cash-child-mark" aria-hidden="true">↳</span>}
                      {r.description || r.module || "قید نقدی"}
                    </b>
                    {r.module && <small className="roz-row-module">{r.module}</small>}
                  </td>
                )}
                {currencyCols.map((c: any, j) => show(3 + j) ? (
                  <td key={c.uid} className="ltr money roz-cash-amt">
                    {String(c.uid) === String(r.ccy) ? <b className={isIn ? "pos" : "neg"}>{fmt(amountOf(r))}</b> : null}
                  </td>
                ) : null)}
                {show(actionIndex) && (
                  <td className="roz-cash-op" style={{ width: widthOf(actionIndex), minWidth: widthOf(actionIndex) }}>
                    {!r.attached && (
                      <div className="roz-cash-actions">
                        <button type="button" className="act act-view" title="دفتر حساب شرکت" onClick={onLedger}><BookOpen size={12} /></button>
                        <button type="button" className="act act-view" title="ویرایش همین قید" onClick={() => onEdit(r)}><Pencil size={12} /></button>
                        <button type="button" className="act danger" title="حذف همین قید" onClick={() => onDelete(r)}><Trash2 size={12} /></button>
                      </div>
                    )}
                  </td>
                )}
              </tr>
            ))}
            {!visible.length && (
              <tr><td colSpan={colCount}><div className="roz-cash-empty">{filtered ? "برای این فیلتر قیدی پیدا نشد" : (isIn ? "آمدی ثبت نشده است" : "رفتی ثبت نشده است")}</div></td></tr>
            )}
          </tbody>
          <tfoot>
            <tr className={isIn ? "tot-in" : "tot-out"}>
              {(["0", "1", "2"] as const).some((x) => show(Number(x))) && (
                <td colSpan={Math.max(1, [0, 1, 2].filter(show).length)} style={{ fontWeight: 900 }}>جمع</td>
              )}
              {currencyCols.map((c: any, j) => show(3 + j) ? (
                <td key={c.uid} className="ltr money roz-cash-amt" style={{ fontWeight: 900 }}>
                  {(totals.get(String(c.uid)) || 0) ? fmt(totals.get(String(c.uid)) || 0) : <span className="roz-cash-na">—</span>}
                </td>
              ) : null)}
              {show(actionIndex) && <td className="roz-cash-op" style={{ width: widthOf(actionIndex), minWidth: widthOf(actionIndex) }} />}
            </tr>
          </tfoot>
        </table>
      </div>
      <Pagination page={current} pages={pages} total={rows.length} onPage={setPage}
        label={isIn ? "آمد" : "رفت"} pageSize={pageSize} onPageSize={(n) => { onPageSize(n); setPage(1); }} />
    </div>
  );
}

function DailyClose({ cards, moduleSummary, scope, date, entries, cname, csym, filterKey, pageSize, onPageSize }: {
  cards: any[]; moduleSummary: Array<{ module: ModuleKind; ccy: string; count: number; debit: number; credit: number }>;
  scope: Scope; date: string;
  entries: Entry[]; cname: (u: string) => string; csym: (u: string) => string; filterKey: string;
  pageSize: number; onPageSize: (n: number) => void;
}) {
  const [page, setPage] = useState(1);
  const tableScope = useRef<HTMLDivElement>(null);
  const cols = useColumnVisibility("roznamcha-daily");
  const pages = Math.max(1, Math.ceil(moduleSummary.length / pageSize));
  const current = Math.min(page, pages);
  const visible = moduleSummary.slice((current - 1) * pageSize, current * pageSize);
  useEffect(() => { setPage(1); }, [moduleSummary.length, pageSize, filterKey]);
  return (
    <div className="roz-daily">
      <CashCards cards={cards} scope={scope} date={date} />

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-head"><div><h3>جمع ماژول‌ها</h3><div className="sub">تعداد و جمع بنام/جمع هر ماژول به تفکیک ارز</div></div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span className="chip blue">{entries.length.toLocaleString("fa-AF")} معامله</span>
            <ColumnMenu labels={["ماژول", "ارز", "تعداد", "بنام", "جمع", "خالص"]}
              hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset}
              widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} />
          </div>
        </div>
        {moduleSummary.length ? (
          <div className="table-wrap" ref={tableScope}>
            <ColumnHider scopeRef={tableScope} hidden={cols.hidden} widths={cols.widths} />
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
        ) : <Empty title="در این بازه معامله‌ای نیست" desc="بازه یا فیلتر را تغییر دهید" />}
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
