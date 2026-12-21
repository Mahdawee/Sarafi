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
export function sentCashCommission(h: any): CommissionLine | null {
  const amount = num(h?.credit_commission);
  const ccy = String(h?.credit_commission_currency || h?.send_currency || "");
  if (!(amount > 0) || !ccy) return null;
  const number = String(h?.hawala_num ?? "").trim();
  return { ccy, amount, description: `کمیشن حساب شرکت${number ? ` ${number}` : ""}` };
}
