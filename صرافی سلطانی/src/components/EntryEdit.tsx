import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { createExchange, createJournal, createTransactions, deleteByUid } from "../db/accounting";
import { DatePicker, CustomerPicker, Field, Modal, SearchSelect, useToast } from "./ui";
import { num } from "../lib/format";
import { CustomerBalanceLine } from "./BalanceHint";

/** ویرایش اسناد ژورنال، تبادله و انتقالات با بازسازی امن قیدها. */
export function EntryEditModal({
  open, kind, row, currencies, customers, onClose, onSaved,
}: {
  open: boolean;
  kind: "journal" | "exchange" | "transaction";
  row: any;
  currencies: any[];
  customers: any[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const ccyOptions = currencies.map((c: any) => ({ value: c.uid, label: c.name, sub: c.symbol }));
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState<any>({});
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const isExchangeJournal = kind === "journal" && row?.journal_type === "exchange";

  useEffect(() => {
    if (!open || !row) return;
    setF({
      date: row.hawala_date || row.exchange_date || row.journal_date || row.transaction_date || "",
      num: String(row.hawala_num || row.rec_hawala_num || row.transaction_num || row.num || ""),
      account: row.account || "",
      transType: row.transaction_type || "debit",
      currency: row.transaction_currency || row.currency || row.purchase_currency || row.send_currency
        || (row.transaction_type === "credit" ? row.recieved_currency : row.paid_currency) || "",
      amount: row.transaction_amount || row.amount || row.purchase_amount
        || (row.transaction_type === "credit" ? row.recieved_amount : row.paid_amount) || "",
      paidCurrency: row.paid_currency || "",
      paidAmount: row.paid_amount || "",
      recCurrency: row.recieved_currency || "",
      recAmount: row.recieved_amount || "",
      rate: row.rate || 1,
      formula: (kind === "exchange" ? row.exchange_calculation_type : row.calculation_type) === "divide"
        ? "divide" : "multiply",
      exchangeType: row.exchange_type || "cash_exchange",
      salePurchase: row.sale_purchase_ex || "purchase",
      purchaseCurrency: row.purchase_currency || "",
      saleCurrency: row.sale_currency || "",
      purchaseAmount: row.purchase_amount || "",
      saleAmount: row.sale_amount || "",
      purchaseAccount: row.purchase_account || "",
      saleAccount: row.sale_account || "",
      fromAccount: row.transaction_from_account || row.from_account || "",
      toAccount: row.transaction_to_account || row.to_account || "",
      fromCommission: row.transaction_from_commission || row.from_commission || 0,
      toCommission: row.transaction_to_commission || row.to_commission || 0,
      profitLoss: row.profit_loss || 0,
      profitStatus: row.profit_status || "neutral",
      description: row.description || "",
      mashkok: row.mashkok === "yes",
      comm: row.comm === "yes",
    });
  }, [open, row]);

  async function save() {
    if (!row) return;
    if (!f.date) { toast.push("تاریخ را وارد کنید", "error"); return; }
    setBusy(true);
    try {
      if (kind === "transaction") {
        if (!f.fromAccount || !f.toAccount) throw new Error("حساب مبدأ و مقصد را انتخاب کنید");
        if (f.fromAccount === f.toAccount) throw new Error("حساب مبدأ و مقصد نباید یکی باشد");
        if (num(f.amount) <= 0) throw new Error("مبلغ انتقال را وارد کنید");
        await createTransactions([{
          date: f.date, transactionType: row.transaction_type, num: f.num,
          currency: f.currency, amount: num(f.amount),
          fromAccount: f.fromAccount, toAccount: f.toAccount,
          fromCommission: num(f.fromCommission), toCommission: num(f.toCommission),
          description: f.description, status: row.status === "cancelled" ? "pending" : row.status,
        }]);
        await deleteByUid("Transaction", row.uid);
      } else if (kind === "exchange") {
        if (f.purchaseCurrency === f.saleCurrency) throw new Error("ارز خرید و فروش نباید یکی باشد");
        if (num(f.purchaseAmount) <= 0 || num(f.saleAmount) <= 0) throw new Error("مبلغ خرید و فروش را وارد کنید");
        if (f.exchangeType !== "cash_exchange" && (!f.purchaseAccount || !f.saleAccount)) throw new Error("حساب خرید و فروش را انتخاب کنید");
        await createExchange([{
          date: f.date, exchangeType: f.exchangeType, salePurchase: f.salePurchase,
          purchaseCurrency: f.purchaseCurrency, saleCurrency: f.saleCurrency,
          rate: num(f.rate), purchaseAmount: num(f.purchaseAmount), saleAmount: num(f.saleAmount),
          formula: f.formula,
          calculationInput: num(f.purchaseAmount) ? "purchase_amount" : "sale_amount",
          purchaseAccount: f.purchaseAccount || undefined, saleAccount: f.saleAccount || undefined,
          description: f.description, profitLoss: num(f.profitLoss), profitStatus: f.profitStatus,
        }]);
        await deleteByUid("Exchange", row.uid);
      } else {
        const base = {
          date: f.date, account: f.account, transType: f.transType,
          description: f.description, mashkok: f.mashkok, comm: f.comm,
          voucherId: row.voucher_id || undefined,
        };
        if (isExchangeJournal) {
          if (!f.paidCurrency || !f.recCurrency || f.paidCurrency === f.recCurrency) throw new Error("ارز برد و رسید نباید یکی باشد");
          if (num(f.paidAmount) <= 0 || num(f.recAmount) <= 0) throw new Error("مبلغ برد و رسید را وارد کنید");
          await createJournal([{
            ...base, journalType: "exchange",
            paidCurrency: f.paidCurrency, paidAmount: num(f.paidAmount),
            recCurrency: f.recCurrency, recAmount: num(f.recAmount),
            rate: num(f.rate), formula: f.formula,
          }]);
        } else {
          if (!f.currency || num(f.amount) <= 0) throw new Error("ارز و مبلغ را وارد کنید");
          await createJournal([{ ...base, journalType: "simple", currency: f.currency, amount: num(f.amount) }]);
        }
        await deleteByUid("Journal", row.uid);
      }
      toast.push("سند ویرایش شد");
      onSaved();
      onClose();
    } catch (e: any) {
      toast.push(String(e?.message || e), "error");
    } finally { setBusy(false); }
  }

  const title = kind === "transaction" ? "ویرایش انتقال" : kind === "exchange" ? "ویرایش تبادله" : "ویرایش سند روزنامچه";
  return (
    <Modal open={open} onClose={onClose} size="lg" title={title} sub={f.num ? `نمبر ${f.num}` : undefined}
      footer={<><button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? <Loader2 className="spin" size={15} /> : null} ذخیره تغییرات</button><button className="btn" onClick={onClose}>انصراف</button></>}>
      <div className="entry-modal">
        <div className="entry-grid">
          <Field label="تاریخ"><DatePicker className="input ltr" value={f.date || ""} onChange={(e) => set("date", e.target.value)} /></Field>
          {kind === "transaction" && <Field label="نمبر"><input className="input ltr" value={f.num || ""} onChange={(e) => set("num", e.target.value)} /></Field>}
          {kind === "exchange" && <Field label="نوع تبادله">
            <select className="select" value={f.exchangeType} onChange={(e) => set("exchangeType", e.target.value)}>
              <option value="cash_exchange">نقدی</option>
              <option value="account_exchange">از حساب</option>
              <option value="client_to_client">مشتری به مشتری</option>
            </select>
          </Field>}
          {kind === "exchange" && <Field label="خرید / فروش">
            <select className="select" value={f.salePurchase} onChange={(e) => set("salePurchase", e.target.value)}>
              <option value="purchase">خرید</option>
              <option value="sale">فروش</option>
            </select>
          </Field>}
          {kind === "journal" && <Field label="نوع سند">
            <select className="select" value={f.transType} onChange={(e) => set("transType", e.target.value)}>
              <option value="debit">بنام</option>
              <option value="credit">جمع</option>
            </select>
          </Field>}
        </div>

        {kind === "transaction" && (
          <>
            <div className="entry-grid" style={{ marginTop: 10 }}>
              <Field label="از حساب"><CustomerPicker customers={customers} value={f.fromAccount} onChange={(v) => set("fromAccount", v)} allowEmpty={false} /></Field>
              <Field label="به حساب"><CustomerPicker customers={customers} value={f.toAccount} onChange={(v) => set("toAccount", v)} allowEmpty={false} /></Field>
            </div>
            <div className="entry-grid entry-grid-4" style={{ marginTop: 10 }}>
              <Field label="ارز"><SearchSelect value={f.currency} onChange={(v) => set("currency", v)} options={ccyOptions} /></Field>
              <Field label="مبلغ"><input className="input ltr" value={f.amount ?? ""} onChange={(e) => set("amount", e.target.value)} /></Field>
              <Field label="کمیشن مبدأ"><input className="input ltr" value={f.fromCommission ?? ""} onChange={(e) => set("fromCommission", e.target.value)} /></Field>
              <Field label="کمیشن مقصد"><input className="input ltr" value={f.toCommission ?? ""} onChange={(e) => set("toCommission", e.target.value)} /></Field>
            </div>
            <div className="entry-grid entry-grid-2" style={{ marginTop: 8 }}>
              <CustomerBalanceLine label="موجودی حساب بنام" customer={f.fromAccount} currency={f.currency} mode="debit" />
              <CustomerBalanceLine label="موجودی حساب رسید" customer={f.toAccount} currency={f.currency} mode="credit" />
            </div>
          </>
        )}

        {kind === "exchange" && (
          <>
            <div className="entry-grid entry-grid-4" style={{ marginTop: 10 }}>
              <Field label="ارز خرید"><SearchSelect value={f.purchaseCurrency} onChange={(v) => set("purchaseCurrency", v)} options={ccyOptions} /></Field>
              <Field label="مبلغ خرید"><input className="input ltr" value={f.purchaseAmount ?? ""} onChange={(e) => set("purchaseAmount", e.target.value)} /></Field>
              <Field label="ارز فروش"><SearchSelect value={f.saleCurrency} onChange={(v) => set("saleCurrency", v)} options={ccyOptions} /></Field>
              <Field label="مبلغ فروش"><input className="input ltr" value={f.saleAmount ?? ""} onChange={(e) => set("saleAmount", e.target.value)} /></Field>
            </div>
            <div className="entry-grid entry-grid-4" style={{ marginTop: 10 }}>
              <Field label="نرخ"><input className="input ltr" value={f.rate ?? ""} onChange={(e) => set("rate", e.target.value)} /></Field>
              <Field label="سود / ضرر"><input className="input ltr" value={f.profitLoss ?? ""} onChange={(e) => {
                const v = e.target.value;
                const n = num(v);
                setF((x: any) => ({ ...x, profitLoss: v, profitStatus: n < 0 ? "loss" : n > 0 ? "profit" : "neutral" }));
              }} /></Field>
              <Field label="وضعیت"><select className="select" value={f.profitStatus} onChange={(e) => set("profitStatus", e.target.value)}><option value="profit">سود</option><option value="loss">ضرر</option><option value="neutral">بی‌طرف</option></select></Field>
              <Field label="حساب خرید"><CustomerPicker customers={customers} value={f.purchaseAccount} onChange={(v) => set("purchaseAccount", v)} /></Field>
            </div>
            <div className="entry-grid" style={{ marginTop: 10 }}>
              <Field label="حساب فروش"><CustomerPicker customers={customers} value={f.saleAccount} onChange={(v) => set("saleAccount", v)} /></Field>
              <Field label="نوع محاسبه"><select className="select" value={f.formula} onChange={(e) => set("formula", e.target.value)}><option value="multiply">ضرب</option><option value="divide">تقسیم</option></select></Field>
            </div>
            <div className="entry-grid entry-grid-2" style={{ marginTop: 8 }}>
              <CustomerBalanceLine label="موجودی خرید از حساب" customer={f.purchaseAccount} currency={f.purchaseCurrency} mode="pair" />
              <CustomerBalanceLine label="موجودی فروش به حساب" customer={f.saleAccount} currency={f.saleCurrency} mode="pair" />
            </div>
          </>
        )}

        {kind === "journal" && (
          <>
            <div className="entry-grid" style={{ marginTop: 10 }}>
              <Field label="حساب"><CustomerPicker customers={customers} value={f.account} onChange={(v) => set("account", v)} allowEmpty={false} /></Field>
            </div>
            {!isExchangeJournal ? (
              <>
                <div className="entry-grid" style={{ marginTop: 10 }}>
                  <Field label="ارز"><SearchSelect value={f.currency} onChange={(v) => set("currency", v)} options={ccyOptions} /></Field>
                  <Field label="مبلغ"><input className="input ltr" value={f.amount ?? ""} onChange={(e) => set("amount", e.target.value)} /></Field>
                </div>
                <div className="entry-grid" style={{ marginTop: 8 }}>
                  <CustomerBalanceLine label="بیلانس مشتری" customer={f.account} currency={f.currency} mode="net" />
                </div>
              </>
            ) : (
              <>
                <div className="entry-grid entry-grid-4" style={{ marginTop: 10 }}>
                  <Field label="ارز برد"><SearchSelect value={f.paidCurrency} onChange={(v) => set("paidCurrency", v)} options={ccyOptions} /></Field>
                  <Field label="مبلغ برد"><input className="input ltr" value={f.paidAmount ?? ""} onChange={(e) => set("paidAmount", e.target.value)} /></Field>
                  <Field label="ارز رسید"><SearchSelect value={f.recCurrency} onChange={(v) => set("recCurrency", v)} options={ccyOptions} /></Field>
                  <Field label="مبلغ رسید"><input className="input ltr" value={f.recAmount ?? ""} onChange={(e) => set("recAmount", e.target.value)} /></Field>
                </div>
                <div className="entry-grid" style={{ marginTop: 10 }}>
                  <Field label="نرخ"><input className="input ltr" value={f.rate ?? ""} onChange={(e) => set("rate", e.target.value)} /></Field>
                  <Field label="نوع محاسبه"><select className="select" value={f.formula} onChange={(e) => set("formula", e.target.value)}><option value="multiply">ضرب</option><option value="divide">تقسیم</option></select></Field>
                </div>
                <div className="entry-grid entry-grid-2" style={{ marginTop: 8 }}>
                  <CustomerBalanceLine label="موجودی حساب جمع" customer={f.account} currency={f.recCurrency} mode="credit" />
                  <CustomerBalanceLine label="موجودی حساب بنام" customer={f.account} currency={f.paidCurrency} mode="debit" />
                </div>
              </>
            )}
          </>
        )}

        <div className="entry-grid" style={{ marginTop: 10 }}>
          <Field label="تفصیلات"><input className="input" value={f.description || ""} onChange={(e) => set("description", e.target.value)} /></Field>
          {kind === "journal" && <Field label="علامت‌ها">
            <div style={{ display: "flex", gap: 16, paddingTop: 9 }}>
              <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={!!f.mashkok} onChange={(e) => set("mashkok", e.target.checked)} /> مشکوک</label>
              <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={!!f.comm} onChange={(e) => set("comm", e.target.checked)} /> کمیشن</label>
            </div>
          </Field>}
        </div>
      </div>
    </Modal>
  );
}
