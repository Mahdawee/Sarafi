import { Suspense, lazy, useEffect, useState } from "react";
import { useApp, loadCustomersForPicker } from "../state/app";

const SentForm = lazy(() => import("../pages/SentHawala").then((m) => ({ default: m.SentModal })));
const RecForm = lazy(() => import("../pages/ReceivedHawala").then((m) => ({ default: m.RecModal })));
const JournalForm = lazy(() => import("../pages/Journal").then((m) => ({ default: m.NewJournalModal })));
const ExchangeForm = lazy(() => import("../pages/Exchange").then((m) => ({ default: m.ExchangeModal })));
const TransactionForm = lazy(() => import("../pages/Transactions").then((m) => ({ default: m.TxModal })));
const ChequeForm = lazy(() => import("../pages/Cheques").then((m) => ({ default: m.ChequeModal })));
const ExpenseForm = lazy(() => import("../pages/Expenses").then((m) => ({ default: m.ExpenseModal })));

export type QuickKind = "journal" | "exchange" | "transaction" | "cheque" | "expense" | "sent" | "rec";

/** هفت عمل «ثبت سریع»؛ فرم ورودی روی همان صفحه باز می‌شود و جابه‌جایی صفحه لازم نیست. */
export const QUICK_ACTIONS: { kind: QuickKind; label: string }[] = [
  { kind: "journal", label: "جمع و بنام" },
  { kind: "exchange", label: "تبادله" },
  { kind: "transaction", label: "انتقالات" },
  { kind: "cheque", label: "چک" },
  { kind: "expense", label: "مصارف" },
  { kind: "sent", label: "ارسال حواله" },
  { kind: "rec", label: "دریافت حواله" },
];

export function QuickActionModal({ kind, onClose }: { kind: QuickKind | null; onClose: () => void }) {
  const { currencies, company, refresh } = useApp();
  const [customers, setCustomers] = useState<any[]>([]);

  useEffect(() => {
    if (!kind) return;
    let live = true;
    loadCustomersForPicker().then((rows) => {
      if (live) setCustomers(rows || []);
    }).catch(() => setCustomers([]));
    return () => { live = false; };
  }, [kind]);

  if (!kind) return null;
  const saved = () => { refresh(); onClose(); };
  const common = { open: true, onClose, currencies, customers, onSaved: saved };

  return (
    <Suspense fallback={null}>
      {kind === "sent" && <SentForm {...common} company={company} />}
      {kind === "rec" && <RecForm {...common} company={company} />}
      {kind === "journal" && <JournalForm {...common} company={company} />}
      {kind === "exchange" && <ExchangeForm {...common} company={company} />}
      {kind === "transaction" && <TransactionForm {...common} />}
      {kind === "cheque" && <ChequeForm {...common} />}
      {kind === "expense" && <ExpenseForm {...common} />}
    </Suspense>
  );
}
