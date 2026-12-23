import { useMemo } from "react";
import { useApp } from "../state/app";
import { useCustomerBalances } from "../lib/hooks";
import { fmt } from "../lib/format";

/**
 * بیلانس زندهٔ یک حساب در یک ارز مشخص.
 *
 * این عدد «ماندهٔ همان ارز» است، نه مجموع جمع و بنام. مطابق قرارداد
 * Mastersoft: مانده = مجموع جمع (بستانکاری) − مجموع بنام (بدهکاری).
 * بنابراین عدد مثبت (سبز) یعنی مشتری از ما بستانکار است و عدد منفی
 * (سرخ) یعنی مشتری به ما بدهکار است.
 */
export function CustomerBalanceLine({
  label, customer, currency, className,
}: {
  label: string;
  customer?: string | null;
  currency?: string | null;
  className?: string;
}) {
  const { currencies, revision } = useApp();
  const { data, loading } = useCustomerBalances(customer || undefined, revision);
  const row = useMemo(() => (data || []).find((b) => b.uid === currency), [data, currency]);
  const ccy = currencies.find((c: any) => c.uid === currency);
  const credit = Number(row?.credit || 0);
  const debit = Number(row?.debit || 0);
  const net = credit - debit;
  const status = net > 0.004 ? "بستانکار" : net < -0.004 ? "بدهکار" : "بی‌طرف";

  let value = "—";
  let tone = "is-zero";
  if (customer && currency) {
    if (loading) { value = "…"; tone = "is-loading"; }
    else {
      value = `${net > 0.004 ? "+" : net < -0.004 ? "−" : ""}${fmt(Math.abs(net))}`;
      tone = net > 0.004 ? "is-positive" : net < -0.004 ? "is-negative" : "is-zero";
    }
  }

  return (
    <div className={`entry-balance-line ${tone} ${className || ""}`.trim()}>
      <span>{label}</span>
      <b dir="ltr" title={ccy ? `${ccy.name} — ${status}` : status}>
        {value}{customer && currency && ccy ? <small> {ccy.name}</small> : null}
      </b>
    </div>
  );
}
