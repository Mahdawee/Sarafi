import { describe, expect, it } from "vitest";
import { sentCashCommission } from "../src/lib/hawala";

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
