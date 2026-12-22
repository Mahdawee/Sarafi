import { describe, expect, it } from "vitest";
import {
  receivedCashCommission, receivedCashDebitCommission, sentCashCommission, sentCashDebitCommission,
} from "../src/lib/hawala";

describe("کمیشن حوالهٔ ارسالی نقد", () => {
  it("مبلغ کمیشن رسید را در ارز خودِ کمیشن، چسبیده به همان حواله برمی‌گرداند", () => {
    expect(sentCashCommission({
      hawala_num: 652, send_currency: "USD", credit_commission: "200",
      credit_commission_currency: "AFN",
    })).toEqual({ ccy: "AFN", amount: 200, description: "کمیشن حساب شرکت 652" });
  });
  it("بدون کمیشن یا بدون ارز، ردیف کمیشن نمی‌سازد", () => {
    expect(sentCashCommission({ hawala_num: 1, send_currency: "USD", credit_commission: "0" })).toBeNull();
    expect(sentCashCommission({ hawala_num: 1, credit_commission: "50", credit_commission_currency: "" })).toBeNull();
    expect(sentCashCommission({ hawala_num: 1, credit_commission: "50" })).toBeNull();
  });
});

describe("کمیشن برد و کمیشن دریافتی", () => {
  it("کمیشن برد حوالهٔ ارسالی با ارز خودش برمی‌گردد", () => {
    expect(sentCashDebitCommission({
      hawala_num: 7, send_currency: "USD", debit_commission: "25", debit_commission_currency: "AFN",
    })).toEqual({ ccy: "AFN", amount: 25, description: "کمیشن برد 7" });
  });
  it("کمیشن دریافتی از ستون‌های جدید و قدیمی خوانده می‌شود", () => {
    expect(receivedCashCommission({ rec_hawala_num: 9, send_currency: "USD", credit_commission: "40", credit_commission_currency: "AFN" }))
      .toEqual({ ccy: "AFN", amount: 40, description: "کمیشن حساب شرکت 9" });
    expect(receivedCashCommission({ rec_hawala_num: 9, send_currency: "USD", com: "30", com_currency: "AFN" }))
      .toEqual({ ccy: "AFN", amount: 30, description: "کمیشن حساب شرکت 9" });
    expect(receivedCashDebitCommission({ rec_hawala_num: 9, send_currency: "USD", debit_commission: "5" }))
      .toEqual({ ccy: "USD", amount: 5, description: "کمیشن برد 9" });
  });
});
