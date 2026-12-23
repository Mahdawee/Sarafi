import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { createReceivedHawala, createSentHawala, deleteByUid } from "../db/accounting";
import { DatePicker, CustomerPicker, Field, Modal, useToast } from "./ui";
import { fmt, num } from "../lib/format";
import { hawalaRepCustomers } from "../lib/hawala";
import { CustomerBalanceLine } from "./BalanceHint";

/**
 * ویرایش حواله‌های ارسالی/دریافتی.
 * فرم ویرایش عیناً همان جزئیات فرم ورودی است (نوعیت، حساب‌ها، ارزها، نرخ،
 * کمیشن، ولایت، معلومات فرستنده/گیرنده و ...). برای حفظ یکپارچگی قیدهای
 * استیتمنت، سند قبلی در یک تراکنش حذف و با همان نمبر/معلومات دوباره ثبت می‌شود.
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
  const [busy, setBusy] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [f, setF] = useState<any>({});
  const set = (k: string, v: any) => setF((x: any) => {
    const next = { ...x, [k]: v };
    if (k === "hawalaIsRate" && v === "simple" && x.sendCurrency) next.recCurrency = x.sendCurrency;
    if (k === "sendCurrency" && x.hawalaIsRate !== "exchange") next.recCurrency = v;
    return next;
  });
  const isExchange = f.hawalaIsRate === "exchange";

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
  const computedRec = useMemo(() => {
    if (!isExchange) return num(f.sendAmount);
    const rate = num(f.rate);
    if (!rate) return num(f.recAmount);
    const result = f.formula === "divide" ? num(f.sendAmount) / rate : num(f.sendAmount) * rate;
    return Math.round(result * 100) / 100;
  }, [isExchange, f.sendAmount, f.recAmount, f.rate, f.formula]);

  useEffect(() => {
    if (!open || !row) return;
    const hasInfo = !!(row.sender_info_name || row.sender_info_father_name || row.sender_info_mobile
      || row.sender_info_address || row.sender_info_tazkira || row.reciever_info_name
      || row.reciever_info_father_name || row.reciever_info_mobile || row.reciever_info_address
      || row.reciever_info_tazkira);
    setShowInfo(hasInfo);
    const calc = kind === "sent" ? row.sent_hawala_calculation_type : row.rec_hawala_calculation_type;
    setF({
      date: kind === "sent" ? row.hawala_date : row.rec_hawala_date,
      num: String(kind === "sent" ? row.hawala_num : row.rec_hawala_num || ""),
      hawalaType: row.hawala_type || "sent_hawala_cash",
      recHawalaType: row.rec_hawala_type || "rec_hawala_without_account",
      hawalaIsRate: (kind === "sent" ? row.hawala_is_rate : row.rec_hawala_is_rate) || "simple",
      sender: row.sender_name || "",
      receiver: row.reciever_name || "",
      fromAccount: row.from_account || "",
      toAccount: row.to_account || "",
      sendCurrency: row.send_currency || "",
      sendAmount: row.send_amount ?? "",
      recCurrency: kind === "sent" ? row.recieved_currency : row.rec_currency,
      recAmount: kind === "sent" ? row.recieved_amount : row.rec_amount,
      rate: row.rate ?? 1,
      formula: String(calc || "").startsWith("divide") ? "divide" : "multiply",
      commission: kind === "sent" ? row.credit_commission : (row.credit_commission ?? row.com),
      commissionCurrency: kind === "sent" ? row.credit_commission_currency : (row.com_currency || row.credit_commission_currency),
      debitCommission: row.debit_commission,
      debitCommissionCurrency: row.debit_commission_currency,
      description: row.description || "",
      province: row.province || "",
      nic: row.nic || "",
      nicCopy: row.nic_copy || "",
      senderInfoName: row.sender_info_name || "",
      senderFather: row.sender_info_father_name || "",
      senderMobile: row.sender_info_mobile || "",
      senderAddress: row.sender_info_address || "",
      senderTazkira: row.sender_info_tazkira || "",
      recieverInfoName: row.reciever_info_name || "",
      recieverFather: row.reciever_info_father_name || "",
      recieverMobile: row.reciever_info_mobile || "",
      recieverAddress: row.reciever_info_address || "",
      recieverTazkira: row.reciever_info_tazkira || "",
    });
  }, [open, row, kind]);

  async function save() {
    if (!row) return;
    if (!f.date) { toast.push("تاریخ را وارد کنید", "error"); return; }
    if (!/^\d+$/.test(String(f.num || "").trim())) { toast.push("نمبر حواله باید عدد باشد", "error"); return; }
    if (!f.sendCurrency) { toast.push("ارز ارسال را انتخاب کنید", "error"); return; }
    if (num(f.sendAmount) <= 0) { toast.push("مبلغ حواله را وارد کنید", "error"); return; }
    if (!f.sender || !f.receiver) { toast.push("نام فرستنده و گیرنده ضروری است", "error"); return; }
    if (kind === "sent" && f.hawalaType === "sent_hawala_account" && !f.fromAccount) {
      toast.push("حساب مبدأ را انتخاب کنید", "error"); return;
    }
    if (kind === "rec" && !f.fromAccount) { toast.push("از حساب را انتخاب کنید", "error"); return; }
    if (isExchange && (!f.recCurrency || f.sendCurrency === f.recCurrency)) {
      toast.push("در حوالهٔ تبادله‌ای، ارز ارسال و دریافت نباید یکی باشد", "error"); return;
    }
    setBusy(true);
    try {
      const info = {
        senderInfo: {
          name: f.senderInfoName, fatherName: f.senderFather, mobile: f.senderMobile,
          address: f.senderAddress, tazkira: f.senderTazkira,
        },
        recieverInfo: {
          name: f.recieverInfoName, fatherName: f.recieverFather, mobile: f.recieverMobile,
          address: f.recieverAddress, tazkira: f.recieverTazkira,
        },
      };
      const recCurrency = isExchange ? (f.recCurrency || f.sendCurrency) : f.sendCurrency;
      const recAmount = isExchange ? (num(f.recAmount) || computedRec) : num(f.sendAmount);
      if (kind === "sent") {
        await createSentHawala([{
          date: f.date, hawalaType: f.hawalaType, hawalaIsRate: f.hawalaIsRate,
          fromAccount: f.hawalaType === "sent_hawala_cash" ? company.uid : f.fromAccount,
          toAccount: f.toAccount || undefined, hawalaNum: f.num,
          sender: f.sender, receiver: f.receiver,
          sendCurrency: f.sendCurrency, sendAmount: num(f.sendAmount),
          recCurrency, recAmount,
          rate: isExchange ? num(f.rate) : 1, formula: f.formula,
          creditCommissionCurrency: f.commissionCurrency || f.sendCurrency, creditCommission: num(f.commission),
          debitCommissionCurrency: f.debitCommissionCurrency || f.sendCurrency, debitCommission: num(f.debitCommission),
          description: f.description, province: f.province, nic: f.nic || row.nic || undefined,
          status: row.status === "cancelled" ? "passed" : row.status,
          ...info,
        }]);
        await deleteByUid("Sent Hawala", row.uid);
      } else {
        await createReceivedHawala([{
          date: f.date, recHawalaType: f.recHawalaType, hawalaIsRate: f.hawalaIsRate,
          hawalaStatusType: f.recHawalaType === "rec_hawala_with_account" ? "hawala_status_account" : "hawala_status_cash",
          fromAccount: f.fromAccount, toAccount: f.toAccount || undefined, hawalaNum: f.num,
          sender: f.sender, receiver: f.receiver,
          sendCurrency: f.sendCurrency, sendAmount: num(f.sendAmount),
          recCurrency, recAmount,
          rate: isExchange ? num(f.rate) : 1, formula: f.formula,
          commissionCurrency: f.commissionCurrency || f.sendCurrency, commission: num(f.commission),
          debitCommissionCurrency: f.debitCommissionCurrency || f.sendCurrency, debitCommission: num(f.debitCommission),
          description: f.description, province: f.province, nic: f.nic, nicCopy: f.nicCopy || undefined,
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

  const fromCurrency = f.sendCurrency;
  const toCurrency = isExchange ? f.recCurrency : f.sendCurrency;
  const balanceFrom = kind === "sent"
    ? (f.hawalaType === "sent_hawala_cash" ? company?.uid : f.fromAccount)
    : f.fromAccount;
  const balanceTo = kind === "sent" ? f.toAccount : f.toAccount;

  return (
    <Modal open={open} onClose={onClose} size="lg" title={kind === "sent" ? "ویرایش حوالهٔ ارسالی" : "ویرایش حوالهٔ دریافتی"}
      sub={row ? `نمبر ${kind === "sent" ? row.hawala_num : row.rec_hawala_num}` : undefined}
      footer={<><button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? <Loader2 className="spin" size={15} /> : null} ذخیره تغییرات</button><button className="btn" onClick={onClose}>انصراف</button></>}>
      <div className="entry-modal">
        <div className="entry-grid">
          <Field label={kind === "sent" ? "تبادله/ساده؟" : "نوع معامله"}>
            <select className="select" value={f.hawalaIsRate || "simple"} onChange={(e) => set("hawalaIsRate", e.target.value)}>
              <option value="simple">ساده</option><option value="exchange">تبادله</option>
            </select>
          </Field>
          <Field label={kind === "sent" ? "حسابی/نقده؟" : "نوع حواله"}>
            {kind === "sent" ? (
              <select className="select" value={f.hawalaType || "sent_hawala_cash"} onChange={(e) => set("hawalaType", e.target.value)}>
                <option value="sent_hawala_cash">نقده</option><option value="sent_hawala_account">حسابی</option>
              </select>
            ) : (
              <select className="select" value={f.recHawalaType || "rec_hawala_without_account"} onChange={(e) => set("recHawalaType", e.target.value)}>
                <option value="rec_hawala_without_account">نقد</option>
                <option value="rec_hawala_with_account">به حساب</option>
              </select>
            )}
          </Field>
          <Field label="ولایت"><input className="input" placeholder="ولایت" value={f.province || ""} onChange={(e) => set("province", e.target.value)} /></Field>
          <Field label="جزئیات / تفصیل"><input className="input" placeholder="جزئیات" value={f.description || ""} onChange={(e) => set("description", e.target.value)} /></Field>
        </div>

        <div className="entry-grid" style={{ marginTop: 10 }}>
          <Field label="تاریخ"><DatePicker className="input ltr" value={f.date || ""} onChange={(e) => set("date", e.target.value)} /></Field>
          <Field label="نمبر حواله"><input className="input ltr" inputMode="numeric" value={f.num || ""} onChange={(e) => set("num", e.target.value)} /></Field>
          <Field label={<>نام فرستنده <button type="button" className="ms-info-plus" title="Add More information!" onClick={() => setShowInfo((v) => !v)}>+</button></>}>
            <input className="input" value={f.sender || ""} onChange={(e) => set("sender", e.target.value)} />
          </Field>
          <Field label={<>نام گیرنده <button type="button" className="ms-info-plus" title="Add More information!" onClick={() => setShowInfo((v) => !v)}>+</button></>}>
            <input className="input" value={f.receiver || ""} onChange={(e) => set("receiver", e.target.value)} />
          </Field>
        </div>

        <div className={`entry-grid ${isExchange ? "entry-grid-2" : ""}`} style={{ marginTop: 14 }}>
          <div className="group-box" style={isExchange ? undefined : { gridColumn: "1 / -1" }}>
            <div className="group-box-head">مبلغ گرفته شده از مشتری برای حواله کردن</div>
            <div className="entry-grid entry-grid-2">
              <Field label="از ارسال شده">
                <select className="select" value={f.sendCurrency || ""} onChange={(e) => set("sendCurrency", e.target.value)}>
                  <option value="">--انتخاب--</option>
                  {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
                </select>
              </Field>
              <Field label="مبلغ ارسالی"><input className="input ltr" inputMode="decimal" placeholder="0" value={f.sendAmount ?? ""} onChange={(e) => set("sendAmount", e.target.value)} /></Field>
            </div>
          </div>
          {isExchange && (
            <div className="group-box">
              <div className="group-box-head">مبلغ تبادله شده برای اجرا نمودن</div>
              <div className="entry-grid entry-grid-2">
                <Field label="ارز تبادله">
                  <select className="select" value={f.recCurrency || ""} onChange={(e) => set("recCurrency", e.target.value)}>
                    {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
                  </select>
                </Field>
                <Field label="مبلغ تبادله شده">
                  <input className="input ltr" inputMode="decimal" placeholder={fmt(computedRec)} value={f.recAmount ?? ""} onChange={(e) => set("recAmount", e.target.value)} />
                </Field>
              </div>
              <div className="entry-grid entry-grid-2" style={{ marginTop: 8 }}>
                <Field label="نرخ"><input className="input ltr" value={f.rate ?? ""} onChange={(e) => set("rate", e.target.value)} /></Field>
                <Field label="فارمول">
                  <select className="select" value={f.formula || "multiply"} onChange={(e) => set("formula", e.target.value)}>
                    <option value="multiply">ضرب (×)</option><option value="divide">تقسیم (÷)</option>
                  </select>
                </Field>
              </div>
            </div>
          )}
        </div>

        <div className="entry-grid entry-grid-2" style={{ marginTop: 10 }}>
          <Field label={kind === "sent" ? "از کجا" : "از حساب"}>
            {kind === "sent" && f.hawalaType === "sent_hawala_cash"
              ? <input className="input" readOnly value={company.name} />
              : <CustomerPicker customers={fromCustomers} value={f.fromAccount || ""} onChange={(v) => set("fromAccount", v)} allowEmpty={false} />}
          </Field>
          <Field label={kind === "sent" ? "به کجا" : "به حساب"}><CustomerPicker customers={toCustomers} value={f.toAccount || ""} onChange={(v) => set("toAccount", v)} /></Field>
        </div>
        <div className="entry-grid entry-grid-2" style={{ marginTop: 8 }}>
          <CustomerBalanceLine label="موجودی حساب مبدأ" customer={balanceFrom} currency={fromCurrency} mode="pair" />
          <CustomerBalanceLine label="موجودی حساب مقصد" customer={balanceTo} currency={toCurrency} mode="pair" />
        </div>

        <div className="entry-grid" style={{ marginTop: 10, alignItems: "end" }}>
          <Field label="از کمیشن رسید">
            <select className="select" value={f.commissionCurrency || ""} onChange={(e) => set("commissionCurrency", e.target.value)}>
              <option value="">--انتخاب--</option>
              {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="مبلغ کمیشن رسید"><input className="input ltr" inputMode="decimal" placeholder="0" value={f.commission ?? ""} onChange={(e) => set("commission", e.target.value)} /></Field>
          <Field label="از کمیشن برد">
            <select className="select" value={f.debitCommissionCurrency || ""} onChange={(e) => set("debitCommissionCurrency", e.target.value)}>
              <option value="">--انتخاب--</option>
              {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="مبلغ کمیشن برد"><input className="input ltr" inputMode="decimal" placeholder="0" value={f.debitCommission ?? ""} onChange={(e) => set("debitCommission", e.target.value)} /></Field>
        </div>

        {showInfo && (
          <>
            {kind === "rec" && (
              <div className="entry-grid entry-grid-3" style={{ marginTop: 10 }}>
                <Field label="تذکره"><input className="input ltr" placeholder="00900990990" value={f.nic || ""} onChange={(e) => set("nic", e.target.value)} /></Field>
                <Field label="Upload Nic Copy">
                  <label className="ms-file"><span>{f.nicCopy || "No file chosen"}</span>
                    <input type="file" onChange={(e) => set("nicCopy", e.target.files?.[0]?.name || "")} />
                  </label>
                </Field>
              </div>
            )}
            <div className="entry-grid entry-grid-2" style={{ marginTop: 12 }}>
              <div className="group-box">
                <div className="group-box-head">معلومات فرستنده</div>
                <div className="entry-grid entry-grid-2">
                  <Field label="تخلص"><input className="input" value={f.senderInfoName || ""} onChange={(e) => set("senderInfoName", e.target.value)} /></Field>
                  <Field label="نام پدر"><input className="input" value={f.senderFather || ""} onChange={(e) => set("senderFather", e.target.value)} /></Field>
                  <Field label="موبایل"><input className="input ltr" value={f.senderMobile || ""} onChange={(e) => set("senderMobile", e.target.value)} /></Field>
                  <Field label="ادرس"><input className="input" value={f.senderAddress || ""} onChange={(e) => set("senderAddress", e.target.value)} /></Field>
                  <Field label="تذکره"><input className="input ltr" value={f.senderTazkira || ""} onChange={(e) => set("senderTazkira", e.target.value)} /></Field>
                </div>
              </div>
              <div className="group-box">
                <div className="group-box-head">معلومات گیرنده</div>
                <div className="entry-grid entry-grid-2">
                  <Field label="تخلص"><input className="input" value={f.recieverInfoName || ""} onChange={(e) => set("recieverInfoName", e.target.value)} /></Field>
                  <Field label="نام پدر"><input className="input" value={f.recieverFather || ""} onChange={(e) => set("recieverFather", e.target.value)} /></Field>
                  <Field label="موبایل"><input className="input ltr" value={f.recieverMobile || ""} onChange={(e) => set("recieverMobile", e.target.value)} /></Field>
                  <Field label="ادرس"><input className="input" value={f.recieverAddress || ""} onChange={(e) => set("recieverAddress", e.target.value)} /></Field>
                  <Field label="تذکره"><input className="input ltr" value={f.recieverTazkira || ""} onChange={(e) => set("recieverTazkira", e.target.value)} /></Field>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
