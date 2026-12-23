import { Suspense, lazy, useEffect, useState } from "react";
import { all } from "../db/database";
import { useApp, loadCustomersForPicker } from "../state/app";

const SentEdit = lazy(() => import("./HawalaEdit").then((m) => ({ default: m.HawalaEditModal })));
const RecEdit = lazy(() => import("./HawalaEdit").then((m) => ({ default: m.HawalaEditModal })));
const JournalEdit = lazy(() => import("./EntryEdit").then((m) => ({ default: m.EntryEditModal })));
const ExchangeEdit = lazy(() => import("../pages/Exchange").then((m) => ({ default: m.ExchangeModal })));
const TransactionEdit = lazy(() => import("../pages/Transactions").then((m) => ({ default: m.TxModal })));
const ChequeEdit = lazy(() => import("../pages/Cheques").then((m) => ({ default: m.ChequeModal })));
const ExpenseEdit = lazy(() => import("../pages/Expenses").then((m) => ({ default: m.ExpenseModal })));

export type StatementEditTarget = {
  module: "sent_hawala" | "recieved_hawala" | "journal" | "exchange" | "transactions" | "cheques" | "expenses";
  uid: string;
  link: string;
};

const TABLES: Record<StatementEditTarget["module"], string> = {
  sent_hawala: "sent_hawala",
  recieved_hawala: "recieved_hawala",
  journal: "journal",
  exchange: "exchange",
  transactions: "transactions",
  cheques: "cheques",
  expenses: "expenses",
};

/** ویرایش یک قید استیتمنت روی همان صفحهٔ استیتمنت، بدون تغییر صفحه یا فیلترها. */
export function StatementEditModal({ target, onClose }: {
  target: StatementEditTarget | null;
  onClose: () => void;
}) {
  const { currencies, company, refresh } = useApp();
  const [row, setRow] = useState<any>(null);
  const [customers, setCustomers] = useState<any[]>([]);

  useEffect(() => {
    if (!target) { setRow(null); return; }
    let live = true;
    setRow(null);
    Promise.all([
      all<any>(`SELECT * FROM ${TABLES[target.module]} WHERE uid=?`, [target.uid]),
      loadCustomersForPicker(),
    ]).then(([rows, cs]) => {
      if (!live) return;
      setRow(rows?.[0] || null);
      setCustomers(cs || []);
    }).catch(() => { if (live) setRow(null); });
    return () => { live = false; };
  }, [target]);

  if (!target || !row) return null;
  const saved = () => { refresh(); onClose(); };
  const common = { open: true, currencies, customers, onSaved: saved, onClose };
  return (
    <Suspense fallback={null}>
      {target.module === "sent_hawala" && <SentEdit {...common} kind="sent" row={row} company={company} />}
      {target.module === "recieved_hawala" && <RecEdit {...common} kind="rec" row={row} company={company} />}
      {target.module === "journal" && <JournalEdit {...common} kind="journal" row={row} />}
      {target.module === "exchange" && <ExchangeEdit {...common} initial={row} company={company} />}
      {target.module === "transactions" && <TransactionEdit {...common} initial={row} />}
      {target.module === "cheques" && <ChequeEdit {...common} initial={row} />}
      {target.module === "expenses" && <ExpenseEdit {...common} initial={row} />}
    </Suspense>
  );
}
