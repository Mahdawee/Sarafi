import { useMemo } from "react";
import { useApp } from "../state/app";
import { useCustomerBalances } from "../lib/hooks";
import { fmt } from "../lib/format";

type Mode = "net" | "pair" | "credit" | "debit";

/**
 * موجودی زندهٔ یک حساب در فرم‌های ثبت/ویرایش.
 * جمع = مجموع بستانکاری (credit)، بنام = مجموع بدهکاری (debit).
 * در حالت «net» بیلانس مشتری به شکل جمع/بنام نشان داده می‌شود.
 */
export function CustomerBalanceLine({
  label, customer, currency, mode = "net", className,
}: {
  label: string;
  customer?: string | null;
  currency?: string | null;
  mode?: Mode;
  className?: string;
}) {
  const { currencies, revision } = useApp();
  const { data, loading } = useCustomerBalances(customer || undefined, revision);
  const row = useMemo(() => (data || []).find((b) => b.uid === currency), [data, currency]);
  const ccy = currencies.find((c: any) => c.uid === currency);
  const credit = Number(row?.credit || 0);
  const debit = Number(row?.debit || 0);
  const net = credit - debit;

  let value = "—";
  if (customer && currency) {
    if (loading) value = "…";
    else if (mode === "pair") value = `جمع ${fmt(credit)} · بنام ${fmt(debit)}`;
    else if (mode === "credit") value = fmt(credit);
    else if (mode === "debit") value = fmt(debit);
    else value = `${fmt(Math.abs(net))}${net > 0 ? " (جمع)" : net < 0 ? " (بنام)" : ""}`;
  }

  return (
    <div className={`entry-balance-line ${className || ""}`.trim()}>
      <span>{label}</span>
      <b dir="ltr" title={ccy?.name || ""}>{value}{customer && currency && ccy ? <small> {ccy.name}</small> : null}</b>
    </div>
  );
}
