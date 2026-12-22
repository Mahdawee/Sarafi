import { num } from "./format";

export interface CommissionLine {
  ccy: string;
  amount: number;
  description: string;
}

/**
 * کمیشن رسیدِ حوالهٔ ارسالی نقد، همان ردیفی است که در Mastersoft زیر خود حواله
 * با عنوان «کمیشن حساب شرکت» و در ارز کمیشن (نه لزوماً ارز حواله) می‌آید.
 */
function commissionLine(
  amountValue: any,
  currencyValue: any,
  sendCurrency: any,
  numberValue: any,
  label: string
): CommissionLine | null {
  const amount = num(amountValue);
  const ccy = String(currencyValue || sendCurrency || "");
  if (!(amount > 0) || !ccy) return null;
  const number = String(numberValue ?? "").trim();
  return { ccy, amount, description: `${label}${number ? ` ${number}` : ""}` };
}

export function sentCashCommission(h: any): CommissionLine | null {
  return commissionLine(
    h?.credit_commission, h?.credit_commission_currency, h?.send_currency,
    h?.hawala_num, "کمیشن حساب شرکت"
  );
}

/** کمیشن برد حوالهٔ ارسالی؛ قبلاً نادیده گرفته می‌شد و کیش را زیاد نشان می‌داد. */
export function sentCashDebitCommission(h: any): CommissionLine | null {
  return commissionLine(
    h?.debit_commission, h?.debit_commission_currency, h?.send_currency,
    h?.hawala_num, "کمیشن برد"
  );
}

/** کمیشن حوالهٔ دریافتی؛ در بکاپ قدیمی گاهی در com/commission ذخیره شده است. */
export function receivedCashCommission(h: any): CommissionLine | null {
  return commissionLine(
    h?.credit_commission ?? h?.commission ?? h?.com,
    h?.credit_commission_currency ?? h?.com_currency,
    h?.send_currency, h?.rec_hawala_num, "کمیشن حساب شرکت"
  );
}

export function receivedCashDebitCommission(h: any): CommissionLine | null {
  return commissionLine(
    h?.debit_commission, h?.debit_commission_currency, h?.send_currency,
    h?.rec_hawala_num, "کمیشن برد"
  );
}
