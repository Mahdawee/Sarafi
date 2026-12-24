import { useEffect, useMemo, useState } from "react";
import { Save, Upload } from "lucide-react";
import { useApp } from "../state/app";
import { insertRow, nowSql, todaySql, uid, updateRow } from "../db/util";
import { customerAccountExists, getCompany, nextCustomerAccount, setOpeningBalance } from "../db/accounting";
import { assertQuota } from "../license/quota";
import { DatePicker, Field, FormSection, Modal, useToast } from "./ui";
import { customerTypeOptions, isRepCustomerType } from "../lib/customerTypes";
import { displayName, findReusableTemporaryCustomer, reopenTemporaryCustomer, temporaryIdentityError } from "../db/customerLifecycle";
import { num } from "../lib/format";

/**
 * فرم مشتری مشترک بین صفحهٔ ثبت مشتری، مودال مشتریان و «ثبت سریع» ژورنال.
 *
 * حالت `quick` فقط مشخصات ضروری را نشان می‌دهد و با «مشخصات بیشتر» همان
 * فرم کامل باز می‌شود؛ بنابراین مشتری جدید در همان لحظه قابل انتخاب است و
 * تکمیل KYC/اسناد بعداً از پروفایل انجام می‌شود.
 *
 * ستون‌های موجود جدول `customers` نوشته می‌شوند (شامل `notes` که از قبل در
 * اسکیماست)؛ هیچ ستون/جدول تازه‌ای خارج از اسکیما ساخته نمی‌شود تا بکاپ و
 * هم‌خوانی با Mastersoft دست‌نخورده بماند.
 */
export type CustomerFormResult = Record<string, any> & { uid?: string };

function blankCustomer(): Record<string, any> {
  return {
    firstname: "", lastname: "", business_name: "", account: "", phone: "", whatsapp: "", email: "",
    address: "", type: "customer", customer_type: "regular", type_h_k: "h",
    danger_grade: "low", kyc_expiry: "", tazkira: "", father_name: "", position: "", job: "",
    jawaz: "", jawaz_issue_date: "", jawaz_expiry_date: "", source_of_income: "", monthly_income: "",
    goal_of_account: "", pep: "no", sanction_list: "no", sanctioned: "no", political_person: "no",
    shareholders: "", business_license: "", tin: "", type_of_activity: "", business_phone: "",
    office_number: "", no_of_shareholders: "", business_created_date: "", business_start_date: "",
    bussines_issue_date: "", bussines_expiry_date: "", card_type: "", card_number: "", status: "active",
    is_temporary: "no", statement_access: "no", username: "", password: "", branch_address: "",
    attachment: "", profile_img: "", cnic_img: "", signature_img: "", notes: "",
  };
}

function fileField(
  key: string, label: string, value: string, set: (key: string, value: any) => void,
) {
  return (
    <div className="field" key={key}>
      <label>{label}</label>
      <label className="ms-file">
        <Upload size={15} />
        <span>{value || "No file chosen"}</span>
        <input type="file" onChange={(e) => set(key, e.target.files?.[0]?.name || "")} />
      </label>
    </div>
  );
}

export function CustomerFormModal({
  open, onClose, onSaved, branchId, initial, quick = false, temporaryDefault = false,
}: {
  open: boolean;
  onClose: () => void;
  onSaved?: (customer: CustomerFormResult) => void;
  branchId?: string;
  initial?: any;
  quick?: boolean;
  temporaryDefault?: boolean;
}) {
  const { currencies } = useApp();
  const toast = useToast();
  const TYPES = customerTypeOptions(initial?.type);
  const [busy, setBusy] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [f, setF] = useState<any>(blankCustomer());
  const [openDate, setOpenDate] = useState(todaySql());
  const [openBalances, setOpenBalances] = useState<Record<string, { debit: string; credit: string }>>({});
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const access = f.statement_access === "yes";
  const isEditing = !!initial?.uid;

  useEffect(() => {
    if (!open) return;
    setShowMore(false);
    setOpenDate(todaySql());
    setOpenBalances({});
    if (initial) {
      setF({ ...blankCustomer(), ...initial });
      return;
    }
    setF({
      ...blankCustomer(),
      is_temporary: temporaryDefault ? "yes" : "no",
      customer_type: temporaryDefault ? "temporary" : "regular",
    });
    let alive = true;
    nextCustomerAccount().then((n) => {
      if (alive) setF((x: any) => (String(x.account || "").trim() ? x : { ...x, account: n }));
    }).catch(() => { /* ثبت دستی هم ممکن است */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial?.uid, temporaryDefault]);

  async function submit() {
    if (busy) return;
    if (!String(f.firstname || "").trim() && !String(f.lastname || "").trim()) {
      toast.push("نام مشتری را وارد کنید", "error");
      return;
    }
    const isTemporary = String(f.is_temporary || "") === "yes" || String(f.customer_type || "") === "temporary";
    if (!isEditing && isTemporary) {
      const identityError = temporaryIdentityError({
        firstname: f.firstname, lastname: f.lastname, phone: f.phone, tazkira: f.tazkira,
        father_name: f.father_name, address: f.address, notes: f.notes,
      });
      if (identityError) { toast.push(identityError, "error"); return; }
      const existing = await findReusableTemporaryCustomer({
        firstname: f.firstname, lastname: f.lastname, phone: f.phone, tazkira: f.tazkira,
        father_name: f.father_name, address: f.address, notes: f.notes,
      });
      if (existing) {
        const reopened = await reopenTemporaryCustomer(existing);
        toast.push(`مشتری «${displayName(reopened)}» قبلاً با همین هویت ثبت شده بود؛ همان حساب انتخاب شد`);
        onSaved?.({ ...reopened, name_full: displayName(reopened) });
        onClose();
        return;
      }
    }
    let account = String(f.account || "").trim();
    if (!account && !isEditing) {
      try { account = await nextCustomerAccount(); } catch { /* پایین گزارش می‌شود */ }
      if (account) set("account", account);
    }
    if (!account && !isEditing) {
      toast.push("نمبر حساب مشتری را وارد کنید", "error");
      return;
    }
    if (account && (await customerAccountExists(account, initial?.uid))) {
      toast.push(`نمبر حساب ${account} قبلاً برای مشتری دیگری ثبت شده است`, "error");
      return;
    }
    setBusy(true);
    try {
      if (!isEditing) await assertQuota("customers");
      const name = `${f.firstname || ""} ${f.lastname || ""}`.trim();
      const company = await getCompany();
      const data: Record<string, any> = {
        branch_id: initial?.branch_id || branchId || company?.branchId || null,
        firstname: f.firstname, lastname: f.lastname,
        phone: f.phone, whatsapp: f.whatsapp, email: f.email, address: f.address,
        account: num(account) || null,
        type: f.type || "customer", type_h_k: f.type_h_k,
        tazkira: f.tazkira, father_name: f.father_name, job: f.job || f.position,
        source_of_income: f.source_of_income, monthly_income: f.monthly_income,
        goal_of_account: f.goal_of_account, danger_grade: f.danger_grade,
        is_temporary: isTemporary ? "yes" : "no",
        customer_type: isTemporary ? "temporary" : (f.customer_type || "regular"),
        statement_access: f.statement_access,
        username: access ? f.username : null, password: access ? f.password : null,
        business_name: f.business_name, tin: f.tin,
        business_license: f.business_license, type_of_activity: f.type_of_activity,
        business_phone: f.business_phone, office_number: f.office_number,
        no_of_shareholders: f.no_of_shareholders, position: f.position,
        card_type: f.card_type, card_number: f.card_number, jawaz: f.jawaz,
        jawaz_issue_date: f.jawaz_issue_date || null, jawaz_expiry_date: f.jawaz_expiry_date || null,
        business_created_date: f.business_created_date || null, business_start_date: f.business_start_date || null,
        kyc_expiry: f.kyc_expiry || null, sanction_list: f.sanction_list,
        pep: f.pep, sanctioned: f.sanctioned || f.sanction_list, political_person: f.political_person,
        shareholders: f.shareholders, bussines_issue_date: f.bussines_issue_date || null,
        bussines_expiry_date: f.bussines_expiry_date || null,
        branch_address: f.branch_address, attachment: f.attachment || null,
        profile_img: f.profile_img || null, cnic_img: f.cnic_img || null, signature_img: f.signature_img || null,
        notes: f.notes || null,
        // نوعیت نمایندگی حواله‌جات در Mastersoft با is_customer=yes شناخته
        // می‌شود؛ بقیهٔ حساب‌ها دست‌نخورده می‌مانند.
        is_customer: isRepCustomerType(f.type) ? "yes"
          : (isRepCustomerType(initial?.type) ? "no" : (initial?.is_customer ?? "no")),
        built_in: initial?.built_in || "no",
        is_safe_equalance: initial?.is_safe_equalance || "no",
        status: f.status || initial?.status || "active",
      };
      let saved: CustomerFormResult;
      if (isEditing) {
        await updateRow("customers", initial.id, data);
        saved = { ...initial, ...data };
        toast.push(`مشتری «${name}» ویرایش شد`);
      } else {
        const customerUid = uid("CUS");
        await insertRow("customers", {
          ...data, uid: customerUid, created_at: nowSql(), import_query: "no",
        });
        for (const c of currencies || []) {
          const row = openBalances[c.uid];
          if (!row) continue;
          const debit = num(row.debit);
          const credit = num(row.credit);
          if (!debit && !credit) continue;
          await setOpeningBalance(customerUid, c.uid, debit, credit, openDate || todaySql());
        }
        saved = { ...data, uid: customerUid, name_full: name, branch_id: data.branch_id };
        toast.push(`مشتری «${name}» ساخته شد`);
      }
      onSaved?.(saved);
      onClose();
    } catch (e: any) {
      toast.push(String(e?.message || e), "error");
    } finally {
      setBusy(false);
    }
  }

  function onFormKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "Enter" || e.shiftKey || (e.nativeEvent as any)?.isComposing) return;
    const target = e.target as HTMLInputElement;
    if (!(target instanceof HTMLInputElement)) return;
    if (["file", "checkbox", "radio", "button", "submit", "range", "color"].includes(target.type)) return;
    if (target.disabled || target.readOnly) return;
    // تاریخ و انتخاب‌گر مشتری Enter خودشان را دارند؛ نباید فرم را زودتر ذخیره کنند.
    if (target.classList.contains("date-input") || target.classList.contains("select2-input")) return;
    if (target.closest(".ms-file")) return;
    e.preventDefault();
    void submit();
  }

  const quickFields = (
    <>
      <div className="notice info" style={{ marginBottom: 12 }}>
        مشخصات ضروری را وارد کنید؛ بقیهٔ اطلاعات هویتی، اسناد و موجودی قبلی را می‌توانید بعداً از پروفایل مشتری کامل کنید.
      </div>
      <div className="section-title">اطلاعات ضروری مشتری</div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="نام" req><input className="input" autoFocus value={f.firstname} onChange={(e) => set("firstname", e.target.value)} /></Field>
        <Field label="تخلص / نام خانوادگی"><input className="input" value={f.lastname} onChange={(e) => set("lastname", e.target.value)} /></Field>
        <Field label="شماره حساب"><input className="input ltr" value={f.account} onChange={(e) => set("account", e.target.value)} /></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="تلیفون"><input className="input ltr" value={f.phone} onChange={(e) => set("phone", e.target.value)} placeholder="07xxxxxxxx" /></Field>
        <Field label="واتس‌اپ"><input className="input ltr" value={f.whatsapp} onChange={(e) => set("whatsapp", e.target.value)} /></Field>
        <Field label="نوعیت حساب">
          <select className="select" value={f.type} onChange={(e) => set("type", e.target.value)}>
            {TYPES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="نمبر تذکره"><input className="input ltr" value={f.tazkira} onChange={(e) => set("tazkira", e.target.value)} /></Field>
        <Field label="نوعیت دائمی / موقت">
          <select className="select" value={f.is_temporary === "yes" ? "yes" : "no"} onChange={(e) => {
            set("is_temporary", e.target.value);
            set("customer_type", e.target.value === "yes" ? "temporary" : "regular");
          }}>
            <option value="no">دائمی</option><option value="yes">متفرقه</option>
          </select>
        </Field>
        <Field label="نام پدر"><input className="input" value={f.father_name} onChange={(e) => set("father_name", e.target.value)} /></Field>
      </div>
      <Field label="آدرس"><input className="input" value={f.address} onChange={(e) => set("address", e.target.value)} /></Field>
    </>
  );

  const fullFields = (
    <>
      <FormSection title="اطلاعات اصلی" defaultOpen>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="نام" req><input className="input" value={f.firstname} onChange={(e) => set("firstname", e.target.value)} /></Field>
        <Field label="تخلص / نام خانوادگی"><input className="input" value={f.lastname} onChange={(e) => set("lastname", e.target.value)} /></Field>
        <Field label="نام تجاری / شرکت"><input className="input" value={f.business_name} onChange={(e) => set("business_name", e.target.value)} /></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="شماره حساب"><input className="input ltr" value={f.account} onChange={(e) => set("account", e.target.value)} /></Field>
        <Field label="تلیفون"><input className="input ltr" value={f.phone} onChange={(e) => set("phone", e.target.value)} placeholder="07xxxxxxxx" /></Field>
        <Field label="واتس‌اپ"><input className="input ltr" value={f.whatsapp} onChange={(e) => set("whatsapp", e.target.value)} /></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="ایمیل"><input className="input ltr" value={f.email} onChange={(e) => set("email", e.target.value)} /></Field>
        <Field label="نوعیت حساب"><select className="select" value={f.type} onChange={(e) => set("type", e.target.value)}>
          {TYPES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select></Field>
        <Field label="نوعیت مشتری"><select className="select" value={f.customer_type} onChange={(e) => {
          set("customer_type", e.target.value);
          set("is_temporary", e.target.value === "temporary" ? "yes" : "no");
        }}>
          <option value="regular">عادی</option><option value="temporary">موقت</option><option value="vip">ویژه</option>
        </select></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="حقیقی / حقوقی"><select className="select" value={f.type_h_k} onChange={(e) => set("type_h_k", e.target.value)}>
          <option value="h">حقیقی</option><option value="k">حقوقی</option>
        </select></Field>
        <Field label="کتگوری خطر"><select className="select" value={f.danger_grade} onChange={(e) => set("danger_grade", e.target.value)}>
          <option value="low">کم</option><option value="medium">متوسط</option><option value="high">بلند</option>
        </select></Field>
        <Field label="تاریخ بعدی KYC"><DatePicker className="input" value={f.kyc_expiry} onChange={(e) => set("kyc_expiry", e.target.value)} /></Field>
      </div>
      <div className="grid grid-4" style={{ marginBottom: 12 }}>
        <Field label="ادرس مشتری"><input className="input" value={f.address} onChange={(e) => set("address", e.target.value)} /></Field>
        <Field label="ادرس نمایندگی"><input className="input" value={f.branch_address} onChange={(e) => set("branch_address", e.target.value)} placeholder="کابل یا دیگر" /></Field>
        <Field label="نوعیت دائمی / موقت"><select className="select" value={f.is_temporary === "yes" ? "yes" : "no"} onChange={(e) => {
          set("is_temporary", e.target.value);
          set("customer_type", e.target.value === "yes" ? "temporary" : "regular");
        }}>
          <option value="no">دائمی</option><option value="yes">متفرقه</option>
        </select></Field>
        <Field label="وضعیت حساب"><select className="select" value={f.status || "active"} onChange={(e) => set("status", e.target.value)}>
          <option value="active">فعال</option><option value="inactive">غیرفعال</option>
          {f.status === "archived" && <option value="archived">آرشیو</option>}
        </select></Field>
      </div>

      </FormSection>
      <FormSection title="تفصیل / یادداشت">
        <div className="field" style={{ maxWidth: 560 }}>
          <label>یادداشت یا تفصیل</label>
          <textarea className="input" rows={3} value={f.notes || ""}
            onChange={(e) => set("notes", e.target.value)}
            placeholder="مثلاً: حسابات افتتاحیه از جلد فلان کتاب یا برنامهٔ فلان وارد شده است" />
        </div>
      </FormSection>
      <FormSection title="اطلاعات هویتی (KYC)">
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="نمبر تذکره"><input className="input ltr" value={f.tazkira} onChange={(e) => set("tazkira", e.target.value)} /></Field>
        <Field label="نام پدر"><input className="input" value={f.father_name} onChange={(e) => set("father_name", e.target.value)} /></Field>
        <Field label="وظیفه / سمت"><input className="input" value={f.position || f.job} onChange={(e) => { set("position", e.target.value); set("job", e.target.value); }} /></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="نوعیت کارت هویت"><select className="select" value={f.card_type} onChange={(e) => set("card_type", e.target.value)}>
          <option value="">انتخاب</option><option value="passport">پاسپورت</option><option value="nic">تذکره</option>
        </select></Field>
        <Field label="شماره کارت هویت"><input className="input ltr" value={f.card_number} onChange={(e) => set("card_number", e.target.value)} /></Field>
        <Field label="شماره جواز"><input className="input ltr" value={f.jawaz} onChange={(e) => set("jawaz", e.target.value)} /></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="تاریخ صدور جواز"><DatePicker className="input" value={f.jawaz_issue_date} onChange={(e) => set("jawaz_issue_date", e.target.value)} /></Field>
        <Field label="تاریخ ختم جواز"><DatePicker className="input" value={f.jawaz_expiry_date} onChange={(e) => set("jawaz_expiry_date", e.target.value)} /></Field>
        <Field label="شماره TIN"><input className="input ltr" value={f.tin} onChange={(e) => set("tin", e.target.value)} /></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="منبع عاید"><input className="input" value={f.source_of_income} onChange={(e) => set("source_of_income", e.target.value)} placeholder="تجارت / معاش / زراعت" /></Field>
        <Field label="عاید ماهانه"><input className="input ltr" value={f.monthly_income} onChange={(e) => set("monthly_income", e.target.value)} /></Field>
        <Field label="هدف از حساب"><input className="input" value={f.goal_of_account} onChange={(e) => set("goal_of_account", e.target.value)} /></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="شخص سیاسی (PEP)"><select className="select" value={f.pep} onChange={(e) => set("pep", e.target.value)}><option value="no">خیر</option><option value="yes">بلی</option></select></Field>
        <Field label="در لیست تعزیرات است؟"><select className="select" value={f.sanction_list} onChange={(e) => { set("sanction_list", e.target.value); set("sanctioned", e.target.value); }}><option value="no">خیر</option><option value="yes">بلی</option></select></Field>
        <Field label="سهام‌داران"><input className="input" value={f.shareholders} onChange={(e) => set("shareholders", e.target.value)} /></Field>
      </div>

      </FormSection>
      <FormSection title="معلومات تجارت">
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="شماره جواز تجارت"><input className="input ltr" value={f.business_license} onChange={(e) => set("business_license", e.target.value)} /></Field>
        <Field label="نوعیت فعالیت"><input className="input" value={f.type_of_activity} onChange={(e) => set("type_of_activity", e.target.value)} /></Field>
        <Field label="تعداد سهام‌داران"><input className="input ltr" value={f.no_of_shareholders} onChange={(e) => set("no_of_shareholders", e.target.value)} /></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="تلیفون دفتر"><input className="input ltr" value={f.business_phone} onChange={(e) => set("business_phone", e.target.value)} /></Field>
        <Field label="شماره دفتر"><input className="input ltr" value={f.office_number} onChange={(e) => set("office_number", e.target.value)} /></Field>
        <Field label="تاریخ ثبت تجارت"><DatePicker className="input" value={f.business_created_date} onChange={(e) => set("business_created_date", e.target.value)} /></Field>
      </div>
      <div className="grid grid-2" style={{ marginBottom: 12 }}>
        <Field label="تاریخ صدور جواز تجارت"><DatePicker className="input" value={f.bussines_issue_date} onChange={(e) => set("bussines_issue_date", e.target.value)} /></Field>
        <Field label="تاریخ ختم جواز تجارت"><DatePicker className="input" value={f.bussines_expiry_date} onChange={(e) => set("bussines_expiry_date", e.target.value)} /></Field>
      </div>

      </FormSection>
      <FormSection title="دسترسی به استتمنت">
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="دسترسی به حساب خود میدهید؟"><select className="select" value={f.statement_access} onChange={(e) => set("statement_access", e.target.value)}>
          <option value="no">نه</option><option value="yes">بلی</option>
        </select></Field>
        <Field label="نام کاربری"><input className="input ltr" disabled={!access} value={f.username} onChange={(e) => set("username", e.target.value)} /></Field>
        <Field label="رمز عبور"><input className="input ltr" type="password" disabled={!access} value={f.password} onChange={(e) => set("password", e.target.value)} /></Field>
      </div>
      <Field label="لینک استتمنت" style={{ marginBottom: 12 }}><input className="input ltr" readOnly value="http://www.sarafisoltani.com" style={{ fontSize: 10 }} /></Field>

      </FormSection>
      <FormSection title="اسناد و مدارک">
      <div className="grid grid-4" style={{ marginBottom: 12 }}>
        {fileField("attachment", "اپلود نمودن فایل", f.attachment, set)}
        {fileField("profile_img", "عکس مشتری", f.profile_img, set)}
        {fileField("cnic_img", "کپی تذکره", f.cnic_img, set)}
        {fileField("signature_img", "کپی امضا", f.signature_img, set)}
      </div>
      </FormSection>

      {!isEditing && (
        <>
          <FormSection title="موجودی قبلی برای انتقال حساب‌ها از کتاب به کامپیوتر">
          <div className="stmt-ob-date">
            <Field label="تاریخ حساب افتتاحیه">
              <DatePicker className="input ltr" value={openDate} onChange={(e) => setOpenDate(e.target.value)} />
            </Field>
            <span>همهٔ ردیف‌های افتتاحیهٔ این مشتری با همین تاریخ در استیتمنت ثبت می‌شوند.</span>
          </div>
          <div className="ms-open-table">
            <table className="table">
              <thead><tr><th>واحد پول</th><th>بنام</th><th>جمع</th></tr></thead>
              <tbody>
                {(currencies || []).map((c: any) => {
                  const row = openBalances[c.uid] || { debit: "", credit: "" };
                  const upd = (key: "debit" | "credit", value: string) =>
                    setOpenBalances((o) => ({ ...o, [c.uid]: { ...row, [key]: value } }));
                  return (
                    <tr key={c.uid}>
                      <td style={{ fontWeight: 700 }}>{c.name}</td>
                      <td><input className="input ltr" placeholder="موجودی حساب انتقال شده" value={row.debit} onChange={(e) => upd("debit", e.target.value)} /></td>
                      <td><input className="input ltr" placeholder="انتقال شده از حساب انتقال شده" value={row.credit} onChange={(e) => upd("credit", e.target.value)} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </FormSection>
        </>
      )}
    </>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={initial ? "ویرایش مشتری" : quick ? "ثبت سریع مشتری" : "ثبت مشتری جدید"}
      sub={quick ? "مشتری جدید را همان‌جا بسازید و به سند وصل کنید" : "اطلاعات هویتی و KYC"}
      footer={
        <>
          {quick && !showMore && (
            <button className="btn" type="button" onClick={() => setShowMore(true)}>مشخصات بیشتر</button>
          )}
          {quick && showMore && (
            <button className="btn" type="button" onClick={() => setShowMore(false)}>فرم سریع</button>
          )}
          <button className="btn btn-primary" disabled={busy} onClick={submit}>
            {busy ? <span className="spinner light" /> : <Save size={15} />} ذخیرهٔ مشتری
          </button>
          <button className="btn" type="button" onClick={onClose}>انصراف</button>
        </>
      }
    >
      <div className="customer-form" onKeyDown={onFormKeyDown}>
        {quick && !showMore ? quickFields : fullFields}
      </div>
    </Modal>
  );
}

/** سازگاری با نام قبلی مودال مشتریان. */
export const CustomerModal = CustomerFormModal;
export default CustomerFormModal;
