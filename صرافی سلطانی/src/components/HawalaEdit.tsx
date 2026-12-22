import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { createReceivedHawala, createSentHawala, deleteByUid } from "../db/accounting";
import { DatePicker, CustomerPicker, Field, Modal, SearchSelect, useToast } from "./ui";
import { num } from "../lib/format";
import { hawalaRepCustomers } from "../lib/hawala";

/**
 * ویرایش حواله‌های ارسالی/دریافتی.
 * برای حفظ یکپارچگی قیدهای استیتمنت، سند قبلی در یک تراکنش حذف و با
 * همان نمبر/معلومات دوباره ثبت می‌شود؛ سپس لیست و آمار تازه می‌شوند.
 */
export function HawalaEditModal({
  open, kind, row, currencies, customers, company, onClose, onSaved,
}: {
  open: boolean;
  kind: "sent" | "rec";
  row: any;
  currencies: any[];
  customers: any[];
  company: any;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const ccyOptions = currencies.map((c: any) => ({ value: c.uid, label: c.name, sub: c.symbol }));
  const isExchange = (kind === "sent" ? row?.hawala_is_rate : row?.rec_hawala_is_rate) === "exchange";
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState<any>({});
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  // طرف نمایندگی: دریافت از نمایندگی و ارسال به نمایندگی. حساب فعلی حتی اگر
  // از نوع نمایندگی نباشد در فهرست می‌ماند تا حواله‌های قدیمی بی‌برچسب نشوند.
  const companyOption = useMemo(() => {
    if (!company?.uid) return null;
    return (customers || []).find((c: any) => c.uid === company.uid)
      || { uid: company.uid, name_full: company.name, type: "company" };
  }, [customers, company]);
  const fromCustomers = useMemo(
    () => (kind === "rec"
      ? hawalaRepCustomers(customers, f.fromAccount, companyOption ? [companyOption] : [])
      : customers),
    [kind, customers, f.fromAccount, companyOption]
  );
  const toCustomers = useMemo(
    () => (kind === "sent" ? hawalaRepCustomers(customers, f.toAccount) : customers),
    [kind, customers, f.toAccount]
  );

  useEffect(() => {
    if (!open || !row) return;
    setF({
      date: kind === "sent" ? row.hawala_date : row.rec_hawala_date,
      num: String(kind === "sent" ? row.hawala_num : row.rec_hawala_num),
      sender: row.sender_name || "",
      receiver: row.reciever_name || "",
      fromAccount: row.from_account || "",
      toAccount: row.to_account || "",
      sendCurrency: kind === "sent" ? row.send_currency : row.send_currency,
      sendAmount: kind === "sent" ? row.send_amount : row.send_amount,
      recCurrency: kind === "sent" ? row.recieved_currency : row.rec_currency,
      recAmount: kind === "sent" ? row.recieved_amount : row.rec_amount,
      rate: row.rate ?? 1,
      commission: kind === "sent" ? row.credit_commission : row.credit_commission,
      commissionCurrency: kind === "sent" ? row.credit_commission_currency : row.com_currency,
      debitCommission: row.debit_commission,
      debitCommissionCurrency: row.debit_commission_currency,
      description: row.description || "",
      province: row.province || "",
      nic: row.nic || "",
      status: row.status || "passed",
    });
  }, [open, row, kind]);

  async function save() {
    if (!row) return;
    if (!num(f.sendAmount)) { toast.push("مبلغ حواله را وارد کنید", "error"); return; }
    if (!f.sender || !f.receiver) { toast.push("نام فرستنده و گیرنده ضروری است", "error"); return; }
    setBusy(true);
    try {
      const info = {
        senderInfo: {
          name: row.sender_info_name, fatherName: row.sender_info_father_name, mobile: row.sender_info_mobile,
          address: row.sender_info_address, tazkira: row.sender_info_tazkira,
        },
        recieverInfo: {
          name: row.reciever_info_name, fatherName: row.reciever_info_father_name, mobile: row.reciever_info_mobile,
          address: row.reciever_info_address, tazkira: row.reciever_info_tazkira,
        },
      };
      if (kind === "sent") {
        await createSentHawala([{
          date: f.date, hawalaType: row.hawala_type, hawalaIsRate: row.hawala_is_rate,
          fromAccount: row.hawala_type === "sent_hawala_cash" ? company.uid : f.fromAccount,
          toAccount: f.toAccount || undefined, hawalaNum: f.num,
          sender: f.sender, receiver: f.receiver,
          sendCurrency: f.sendCurrency, sendAmount: num(f.sendAmount),
          recCurrency: row.hawala_is_rate === "exchange" ? f.recCurrency : f.sendCurrency,
          recAmount: row.hawala_is_rate === "exchange" ? num(f.recAmount) : num(f.sendAmount),
          rate: row.hawala_is_rate === "exchange" ? num(f.rate) : 1,
          formula: row.sent_hawala_calculation_type || "multiply",
          creditCommissionCurrency: f.commissionCurrency || f.sendCurrency, creditCommission: num(f.commission),
          debitCommissionCurrency: f.debitCommissionCurrency || f.sendCurrency, debitCommission: num(f.debitCommission),
          description: f.description, province: f.province,
          status: row.status === "cancelled" ? "passed" : row.status,
          ...info,
        }]);
        await deleteByUid("Sent Hawala", row.uid);
      } else {
        await createReceivedHawala([{
          date: f.date, recHawalaType: row.rec_hawala_type, hawalaIsRate: row.rec_hawala_is_rate,
          hawalaStatusType: row.hawala_status_type || undefined,
          fromAccount: f.fromAccount, toAccount: f.toAccount || undefined, hawalaNum: f.num,
          sender: f.sender, receiver: f.receiver,
          sendCurrency: f.sendCurrency, sendAmount: num(f.sendAmount),
          recCurrency: row.rec_hawala_is_rate === "exchange" ? f.recCurrency : f.sendCurrency,
          recAmount: row.rec_hawala_is_rate === "exchange" ? num(f.recAmount) : num(f.sendAmount),
          rate: row.rec_hawala_is_rate === "exchange" ? num(f.rate) : 1,
          commissionCurrency: f.commissionCurrency || f.sendCurrency, commission: num(f.commission),
          debitCommissionCurrency: f.debitCommissionCurrency || f.sendCurrency, debitCommission: num(f.debitCommission),
          description: f.description, province: f.province, nic: f.nic,
          status: (row.status === "passed" || row.status === "done") ? row.status : "pending",
          statusDate: (row.status === "passed" || row.status === "done") ? (row.status_date || undefined) : undefined,
          passCommission: num(row.pass_commission),
          passCommissionCurrency: row.pass_commission_currency || undefined,
          ...info,
        }]);
        await deleteByUid("Rec Hawala", row.uid);
      }
      toast.push("حواله ویرایش شد");
      onSaved();
      onClose();
    } catch (e: any) {
      toast.push(String(e?.message || e), "error");
    } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={onClose} size="lg" title={kind === "sent" ? "ویرایش حوالهٔ ارسالی" : "ویرایش حوالهٔ دریافتی"}
      sub={row ? `نمبر ${kind === "sent" ? row.hawala_num : row.rec_hawala_num}` : undefined}
      footer={<><button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? <Loader2 className="spin" size={15} /> : null} ذخیره تغییرات</button><button className="btn" onClick={onClose}>انصراف</button></>}>
      <div className="entry-modal">
        <div className="entry-grid">
          <Field label="تاریخ"><DatePicker className="input ltr" value={f.date || ""} onChange={(e) => set("date", e.target.value)} /></Field>
          <Field label="نمبر حواله"><input className="input ltr" value={f.num || ""} onChange={(e) => set("num", e.target.value)} /></Field>
          <Field label="ولایت"><input className="input" value={f.province || ""} onChange={(e) => set("province", e.target.value)} /></Field>
          <Field label="تفصیل"><input className="input" value={f.description || ""} onChange={(e) => set("description", e.target.value)} /></Field>
        </div>

        <div className="entry-grid" style={{ marginTop: 10 }}>
          <Field label="فرستنده"><input className="input" value={f.sender || ""} onChange={(e) => set("sender", e.target.value)} /></Field>
          <Field label="گیرنده"><input className="input" value={f.receiver || ""} onChange={(e) => set("receiver", e.target.value)} /></Field>
          <Field label={"از حساب"}>
            <CustomerPicker customers={fromCustomers} value={f.fromAccount || ""} onChange={(v) => set("fromAccount", v)} allowEmpty={kind === "sent"} />
          </Field>
          <Field label="به حساب">
            <CustomerPicker customers={toCustomers} value={f.toAccount || ""} onChange={(v) => set("toAccount", v)} />
          </Field>
        </div>

        <div className={`entry-grid ${isExchange ? "entry-grid-4" : "entry-grid-2"}`} style={{ marginTop: 10 }}>
          <Field label="ارز ارسال">
            <SearchSelect value={f.sendCurrency || ""} onChange={(v) => set("sendCurrency", v)} options={ccyOptions} />
          </Field>
          <Field label="مبلغ ارسال"><input className="input ltr" value={f.sendAmount ?? ""} onChange={(e) => set("sendAmount", e.target.value)} /></Field>
          {isExchange && (
            <>
              <Field label="ارز دریافت">
                <SearchSelect value={f.recCurrency || ""} onChange={(v) => set("recCurrency", v)} options={ccyOptions} />
              </Field>
              <Field label="مبلغ دریافت"><input className="input ltr" value={f.recAmount ?? ""} onChange={(e) => set("recAmount", e.target.value)} /></Field>
            </>
          )}
        </div>

        <div className="entry-grid entry-grid-4" style={{ marginTop: 10 }}>
          <Field label="نرخ"><input className="input ltr" value={f.rate ?? ""} onChange={(e) => set("rate", e.target.value)} /></Field>
          <Field label="کمیشن"><input className="input ltr" value={f.commission ?? ""} onChange={(e) => set("commission", e.target.value)} /></Field>
          <Field label="کمیشن برد"><input className="input ltr" value={f.debitCommission ?? ""} onChange={(e) => set("debitCommission", e.target.value)} /></Field>
          <Field label="ارز کمیشن">
            <SearchSelect value={f.commissionCurrency || ""} onChange={(v) => set("commissionCurrency", v)} options={ccyOptions} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}
