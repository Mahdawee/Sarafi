import { describe, expect, it } from "vitest";
import { cashEffectsFromRows, summarizeCash, type CashSourceRows } from "../src/lib/cash";

const TODAY = "2026-12-19";
const YESTERDAY = "2026-12-18";
const USD = "USD";
const AFN = "AFN";
const COMPANY = "COMPANY";

function rows(): CashSourceRows {
  return {
    companyUid: COMPANY,
    journals: [
      // مشتری به صندوق پرداخت می‌کند: ورود نقد
      { journal_date: TODAY, transaction_type: "credit", account: "C1", recieved_currency: USD, recieved_amount: "100" },
      // صندوق به مشتری پرداخت می‌کند: خروج نقد
      { journal_date: TODAY, transaction_type: "debit", account: "C1", paid_currency: AFN, paid_amount: "500" },
      // تبادلهٔ حساب: ارز برد وارد، ارز رسید خارج
      {
        journal_date: TODAY, journal_type: "exchange", transaction_type: "credit", account: "C1",
        paid_currency: AFN, paid_amount: "1000", recieved_currency: USD, recieved_amount: "10",
      },
      // تبادلهٔ صندوق: هر دو طرف اثر می‌گذارند
      {
        journal_date: TODAY, journal_type: "exchange", transaction_type: "debit", account: COMPANY,
        paid_currency: AFN, paid_amount: "200", recieved_currency: USD, recieved_amount: "50",
      },
      // آینده نباید در «تا امروز» اثر کند
      { journal_date: "2026-12-20", transaction_type: "credit", account: "C1", recieved_currency: USD, recieved_amount: "999" },
    ],
    cashExchanges: [
      { exchange_date: TODAY, purchase_currency: USD, purchase_amount: "100", sale_currency: AFN, sale_amount: "7000" },
    ],
    sentCashHawalas: [
      {
        hawala_date: TODAY, send_currency: USD, send_amount: "1000",
        credit_commission: "200", credit_commission_currency: AFN,
        debit_commission: "10", debit_commission_currency: USD,
      },
    ],
    receivedCashHawalas: [
      {
        status_date: TODAY, rec_currency: USD, rec_amount: "300",
        credit_commission: "10", credit_commission_currency: AFN,
        debit_commission: "5", debit_commission_currency: USD,
        pass_commission: "5", pass_commission_currency: AFN,
      },
    ],
    expenses: [
      { expense_date: TODAY, expense_type: "expense", expense_currency_1: AFN, expense_amount_1: "40" },
      { expense_date: TODAY, expense_type: "income", expense_currency_1: USD, expense_amount_1: "20" },
      // مصرف تبادله‌ای فقط طرف دوم را کم می‌کند
      {
        expense_date: TODAY, expense_type: "exchange_expense",
        expense_currency_1: USD, expense_amount_1: "999",
        expense_currency_2: AFN, expense_amount_2: "60",
      },
    ],
    passedCheques: [
      { cheque_date: TODAY, cheque_account: COMPANY, cheque_currency: USD, cheque_amount: "50" },
      { cheque_date: TODAY, cheque_account: "C1", cheque_currency: USD, cheque_amount: "70" },
    ],
  };
}

function summary() {
  const effects = cashEffectsFromRows(rows());
  // یک اثر دیروز برای تفکیک «دخل دیروز» از موجودی
  effects.push({ date: YESTERDAY, currency: USD, inAmount: 7, outAmount: 0 });
  return summarizeCash(effects, [{ uid: USD }, { uid: AFN }], TODAY, YESTERDAY);
}

describe("موتور نقدی داشبورد", () => {
  it("اثر ژورنال، تبادله، حواله، مصرف و چک را مثل روزنامچه می‌سازد", () => {
    const s = summary();
    const stock = new Map(s.stock.map((r) => [r.currency, r.net]));
    expect(stock.get(USD)).toBe(972); // ۹۶۵ امروز + ۷ دیروز؛ ۹۹۹ آینده حذف شده
    expect(stock.get(AFN)).toBe(-6585);
  });

  it("همهٔ ارزها را برمی‌گرداند، حتی وقتی گردش امروزشان صفر است", () => {
    const s = summary();
    const s2 = summarizeCash([], [{ uid: USD }, { uid: AFN }], TODAY, YESTERDAY);
    expect(s2.stock.map((r) => r.currency)).toEqual([USD, AFN]);
    expect(s2.today).toEqual([{ currency: USD, net: 0 }, { currency: AFN, net: 0 }]);
    expect(s.today).toHaveLength(2);
  });

  it("دخل امروز و دیروز جدا از موجودی محاسبه می‌شوند", () => {
    const s = summary();
    const today = new Map(s.today.map((r) => [r.currency, r.net]));
    const yesterday = new Map(s.yesterday.map((r) => [r.currency, r.net]));
    expect(today.get(USD)).toBe(965);
    expect(today.get(AFN)).toBe(-6585);
    expect(yesterday.get(USD)).toBe(7);
    expect(yesterday.get(AFN)).toBe(0);
  });
});
