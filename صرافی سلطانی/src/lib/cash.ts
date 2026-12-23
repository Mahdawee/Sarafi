import { num } from "./format";
import {
  receivedCashCommission,
  receivedCashDebitCommission,
  sentCashCommission,
  sentCashDebitCommission,
} from "./hawala";

/**
 * موتور اثر نقدی داشبورد.
 *
 * این ماژول همان قواعد «دفتر دخل/کیش» روزنامچه را به‌صورت خالص پیاده می‌کند:
 * ژورنال، تبادلهٔ نقدی، حوالهٔ ارسالی نقد، حوالهٔ دریافتی نقد، مصارف و چک‌های
 * پاس‌شده. انتقالات و حساب افتتاحیه در آن اثری ندارند؛ چون انتقال فقط جابه‌جایی
 * بین دو حساب است و حساب افتتاحیه صرفاً یک قید استیتمنت برای ادامهٔ کار
 * Mastersoft است.
 *
 * خالص بودن این تابع برای تست و بازاستفاده مهم است: صفحهٔ روزنامچه و داشبورد
 * نباید دو تعریف متفاوت از «کیش» داشته باشند.
 */
export interface CashEffect {
  date: string;
  currency: string;
  inAmount: number;
  outAmount: number;
}

export interface CashSourceRows {
  companyUid: string;
  journals?: any[];
  cashExchanges?: any[];
  sentCashHawalas?: any[];
  receivedCashHawalas?: any[];
  expenses?: any[];
  passedCheques?: any[];
}

export interface CashCurrency {
  uid: string;
  name?: string;
  symbol?: string;
}

export interface CashSummaryRow {
  currency: string;
  net: number;
}

export interface CashSummary {
  /** موجودی نقدی تا پایان روز جاری */
  stock: CashSummaryRow[];
  /** خالص ورود/خروج نقدی امروز */
  today: CashSummaryRow[];
  /** خالص ورود/خروج نقدی دیروز */
  yesterday: CashSummaryRow[];
}

const text = (v: any) => String(v ?? "").trim();
const dateOf = (v: any) => text(v).slice(0, 10);

function add(effects: CashEffect[], date: any, currency: any, inAmount: any, outAmount: any): void {
  const ccy = text(currency);
  const inAmt = num(inAmount);
  const outAmt = num(outAmount);
  if (!ccy || (!inAmt && !outAmt)) return;
  effects.push({ date: dateOf(date), currency: ccy, inAmount: inAmt, outAmount: outAmt });
}

/**
 * اثرهای نقدی را از ردیف‌های خام می‌سازد. ترتیب ردیف‌ها اهمیتی ندارد؛
 * محاسبهٔ موجودی بر اساس تاریخ اثر انجام می‌شود.
 */
export function cashEffectsFromRows(rows: CashSourceRows): CashEffect[] {
  const effects: CashEffect[] = [];
  const companyUid = text(rows.companyUid);
  const isCompany = (u: any) => !!companyUid && text(u) === companyUid;

  for (const j of rows.journals || []) {
    const credit = text(j.transaction_type).toLowerCase() === "credit";
    const isExchange = text(j.journal_type).toLowerCase() === "exchange";
    const d = j.journal_date;
    const recCcy = j.recieved_currency;
    const recAmt = j.recieved_amount;
    const paidCcy = j.paid_currency;
    const paidAmt = j.paid_amount;

    if (!isExchange) {
      if (credit) add(effects, d, recCcy, recAmt, 0);
      else add(effects, d, paidCcy, 0, paidAmt);
    } else if (isCompany(j.account)) {
      // نقد صندوق: هر دو طرف اثر می‌گذارند.
      add(effects, d, recCcy, recAmt, 0);
      add(effects, d, paidCcy, 0, paidAmt);
    } else {
      // تبادلهٔ حساب: ارز پرداخت‌شده وارد و ارز دریافت‌شده خارج می‌شود.
      add(effects, d, paidCcy, paidAmt, 0);
      add(effects, d, recCcy, 0, recAmt);
    }
  }

  for (const e of rows.cashExchanges || []) {
    const d = e.exchange_date;
    if (num(e.purchase_amount)) add(effects, d, e.purchase_currency, e.purchase_amount, 0);
    if (num(e.sale_amount)) add(effects, d, e.sale_currency, 0, e.sale_amount);
  }

  for (const h of rows.sentCashHawalas || []) {
    const d = h.hawala_date;
    add(effects, d, h.send_currency, h.send_amount, 0);
    const creditCom = sentCashCommission(h);
    if (creditCom) add(effects, d, creditCom.ccy, creditCom.amount, 0);
    const debitCom = sentCashDebitCommission(h);
    if (debitCom) add(effects, d, debitCom.ccy, 0, debitCom.amount);
  }

  for (const h of rows.receivedCashHawalas || []) {
    // در حوالهٔ دریافتی نقد، پرداخت به مشتری در ارز و مبلغ «دریافتی» است،
    // نه ارز و مبلغ ارسال؛ در حوالهٔ تبادله‌ای این دو متفاوت‌اند.
    const d = h.status_date || h.rec_hawala_date;
    const recCcy = h.rec_currency || h.send_currency;
    const recAmt = num(h.rec_amount) || num(h.send_amount);
    add(effects, d, recCcy, 0, recAmt);

    const creditCom = receivedCashCommission(h);
    if (creditCom) add(effects, d, creditCom.ccy, creditCom.amount, 0);
    const debitCom = receivedCashDebitCommission(h);
    if (debitCom) add(effects, d, debitCom.ccy, 0, debitCom.amount);
    if (num(h.pass_commission) > 0 && text(h.pass_commission_currency)) {
      add(effects, d, h.pass_commission_currency, h.pass_commission, 0);
    }
  }

  for (const e of rows.expenses || []) {
    const d = e.expense_date;
    const isIncome = text(e.expense_type).toLowerCase() === "income";
    const isExchangeExpense = text(e.expense_type).toLowerCase() === "exchange_expense";
    // مصرف تبادله‌ای فقط با ارز/مبلغ دوم قید می‌شود؛ هر دو طرف یک مصرف نیست.
    const parts: any[] = isExchangeExpense && e.expense_currency_2 && num(e.expense_amount_2)
      ? [[e.expense_currency_2, e.expense_amount_2]]
      : [[e.expense_currency_1, e.expense_amount_1]];
    for (const [ccy, amount] of parts) {
      if (!text(ccy) || !num(amount)) continue;
      add(effects, d, ccy, isIncome ? amount : 0, isIncome ? 0 : amount);
    }
  }

  for (const q of rows.passedCheques || []) {
    const d = q.cheque_date;
    const ccy = q.cheque_currency;
    const amount = num(q.cheque_amount);
    if (!text(ccy) || !amount) continue;
    // چک حساب شرکت از صندوق خارج می‌شود؛ چک سایر حساب‌ها به صندوق می‌آید.
    if (isCompany(q.cheque_account)) add(effects, d, ccy, 0, amount);
    else add(effects, d, ccy, amount, 0);
  }

  return effects;
}

/**
 * جمع اثرها را به Stock/دخل امروز/دیروز تبدیل می‌کند. همهٔ ارزهای داده‌شده
 * برگردانده می‌شوند (حتی صفر) تا در موبایل هم ردیف هر ارز دیده شود.
 */
export function summarizeCash(
  effects: CashEffect[],
  currencies: CashCurrency[],
  today: string,
  yesterday: string,
  resolveCurrency?: (value: string) => string
): CashSummary {
  const resolve = (v: string) => {
    const raw = text(v);
    return resolveCurrency ? resolveCurrency(raw) : raw;
  };
  const stock = new Map<string, number>();
  const daily = new Map<string, { today: number; yesterday: number }>();
  for (const f of effects) {
    const ccy = resolve(f.currency);
    if (!ccy) continue;
    const net = f.inAmount - f.outAmount;
    const d = dateOf(f.date);
    // «تا امروز» یعنی اثرهای آینده نباید موجودی فعلی را عوض کنند.
    if (!d || d <= today) stock.set(ccy, (stock.get(ccy) || 0) + net);
    const day = daily.get(ccy) || { today: 0, yesterday: 0 };
    if (d === today) day.today += net;
    if (d === yesterday) day.yesterday += net;
    daily.set(ccy, day);
  }
  const rows = currencies.map((c) => {
    const day = daily.get(c.uid) || { today: 0, yesterday: 0 };
    return { uid: c.uid, net: stock.get(c.uid) || 0, today: day.today, yesterday: day.yesterday };
  });
  return {
    stock: rows.map((r) => ({ currency: r.uid, net: r.net })),
    today: rows.map((r) => ({ currency: r.uid, net: r.today })),
    yesterday: rows.map((r) => ({ currency: r.uid, net: r.yesterday })),
  };
}
