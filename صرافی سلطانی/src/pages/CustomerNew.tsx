import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Save, Upload } from "lucide-react";
import { useApp } from "../state/app";
import { t } from "../i18n/runtime";
import { insertRow, nowSql, num, todaySql, uid } from "../db/util";
import { customerAccountExists, nextCustomerAccount, setOpeningBalance } from "../db/accounting";
import { assertQuota } from "../license/quota";
import { DatePicker, Field, FormSection, PageHead, useToast } from "../components/ui";

/**
 * فرم ثبت مشتری جدید — بازسازی صفحهٔ `customers/add_new.php` و
 * اسکرین‌شات `Screenshots/addcustomer.png`، فیلد به فیلد.
 */
export default function CustomerNew() {
  const { currencies, refresh, company } = useApp();
  const toast = useToast();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Record<string, { debit: string; credit: string }>>({});
  const [openDate, setOpenDate] = useState(todaySql());
  const [f, setF] = useState<any>({
    firstname: "", lastname: "", phone: "", whatsapp: "", email: "", account: "", address: "",
    type: "", statement_access: "no", username: "", password: "",
    card_type: "", card_number: "", kyc_expiry: "", goal_of_account: "", tin: "", danger_grade: "",
    sanction_list: "no", branch_address: "", customer_type: "regular",
    attachment: "", profile_img: "", cnic_img: "", signature_img: "", notes: "",
  });
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const access = f.statement_access === "yes";

  // شمارهٔ حساب مشتری بعدی از آخرین مشتری ثبت‌شده گرفته می‌شود؛ اگر کاربر
  // خودش شماره را وارد کرده باشد، مقدار او را overwrite نمی‌کنیم.
  useEffect(() => {
    let alive = true;
    nextCustomerAccount().then((n) => {
      if (alive) setF((x: any) => (String(x.account || "").trim() ? x : { ...x, account: n }));
    }).catch(() => { /* فرم بدون شمارهٔ خودکار هم قابل تکمیل است */ });
    return () => { alive = false; };
  }, []);

  async function submit() {
    if (!f.firstname.trim() && !f.lastname.trim()) {
      toast.push("نام مشتری را وارد کنید", "error");
      return;
    }
    let account = String(f.account || "").trim();
    if (!account) {
      // اگر شمارهٔ خودکار هنوز بارگذاری نشده بود، همان لحظه می‌گیریم.
      try { account = await nextCustomerAccount(); } catch { /* پایین گزارش می‌شود */ }
      if (account) set("account", account);
    }
    if (!account) {
      toast.push("نمبر حساب مشتری را وارد کنید", "error");
      return;
    }
    if (await customerAccountExists(account)) {
      toast.push(t("نمبر حساب {{0}} قبلاً برای مشتری دیگری ثبت شده است", [account]), "error");
      return;
    }
    setBusy(true);
    try {
      await assertQuota("customers");
      const customerUid = uid("CUS");
      await insertRow("customers", {
        uid: customerUid,
        branch_id: company.branchId || null,
        firstname: f.firstname, lastname: f.lastname,
        phone: f.phone, whatsapp: f.whatsapp, email: f.email,
        account, address: f.address,
        type: f.type || null,
        // در مرجع: «مشتری» یعنی is_customer=no و «نماینده حواله» یعنی yes
        is_customer: f.type === "branch" ? "yes" : "no",
        customer_type: f.customer_type,
        statement_access: f.statement_access,
        username: access ? f.username : null,
        password: access ? f.password : null,
        card_type: f.card_type || null,
        card_number: f.card_number || null,
        kyc_expiry: f.kyc_expiry || null,
        goal_of_account: f.goal_of_account || null,
        tin: f.tin || null,
        danger_grade: f.danger_grade || null,
        sanction_list: f.sanction_list,
        branch_address: f.branch_address,
        attachment: f.attachment || null,
        profile_img: f.profile_img || null,
        cnic_img: f.cnic_img || null,
        signature_img: f.signature_img || null,
        notes: f.notes || null,
        status: "active",
        is_temporary: "no",
        created_at: nowSql(),
        import_query: "no",
      });
      for (const c of currencies) {
        const row = open[c.uid];
        if (!row) continue;
        const debit = num(row.debit), credit = num(row.credit);
        if (!debit && !credit) continue;
        await setOpeningBalance(customerUid, c.uid, debit, credit, openDate || todaySql());
      }
      toast.push("مشتری با موفقیت اضافه شد");
      refresh();
      navigate("/customers");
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
    if (target.classList.contains("date-input") || target.classList.contains("select2-input")) return;
    if (target.closest(".ms-file")) return;
    e.preventDefault();
    void submit();
  }

  const fileField = (key: string, label: string) => (
    <div className="field" key={key}>
      <label>{label}</label>
      <label className="ms-file">
        <Upload size={15} />
        <span>{f[key] || "No file chosen"}</span>
        <input type="file" onChange={(e) => set(key, e.target.files?.[0]?.name || "")} />
      </label>
    </div>
  );

  return (
    <>
      <PageHead title="ثبت مشتری جدید" desc="مشتریان › ثبت مشتری جدید"
        actions={<button className="btn" onClick={() => navigate("/customers")}>بازگشت</button>} />
      <div className="card customer-form" onKeyDown={onFormKeyDown}>
        <div className="card-body">
          <div className="customer-form-section">
            <h3 className="ms-section-title">معلومات مشتری</h3>
            <div className="entry-grid entry-grid-4">
              <div className="field"><label>نام</label><input className="input" value={f.firstname} onChange={(e) => set("firstname", e.target.value)} /></div>
              <div className="field"><label>نام خانوادگی</label><input className="input" value={f.lastname} onChange={(e) => set("lastname", e.target.value)} /></div>
              <div className="field"><label>نوعیت مشتری</label>
                <select className="select" value={f.type} onChange={(e) => set("type", e.target.value)}>
                  <option value="">انتخاب نوعیت</option>
                  <option value="bank">بانک</option>
                  <option value="sarafy">صرافی</option>
                  <option value="branch">نمایندگی حواله‌جات</option>
                  <option value="customer">مشتری</option>
                  <option value="hakiki">مشتری حقیقی</option>
                  <option value="hokmy">مشتری حکمی</option>
                </select>
              </div>
              <div className="field"><label>حساب</label><input className="input ltr" placeholder="xxx-xxx" value={f.account} onChange={(e) => set("account", e.target.value)} /></div>
              <div className="field"><label>شماره تماس</label><input className="input ltr" value={f.phone} onChange={(e) => set("phone", e.target.value)} /></div>
              <div className="field"><label>نمبر وتساپ</label><input className="input ltr" placeholder="+93 7x xxx xxxx" value={f.whatsapp} onChange={(e) => set("whatsapp", e.target.value)} /></div>
              <div className="field"><label>ایمیل</label><input className="input ltr" value={f.email} onChange={(e) => set("email", e.target.value)} /></div>
              <div className="field"><label>ادرس مشتری</label><input className="input" value={f.address} onChange={(e) => set("address", e.target.value)} /></div>
            </div>
          </div>

          <FormSection title="تفصیل / یادداشت" defaultOpen>
            <div className="field" style={{ maxWidth: 560 }}>
              <label>یادداشت یا تفصیل</label>
              <textarea className="input" rows={3} value={f.notes || ""}
                onChange={(e) => set("notes", e.target.value)}
                placeholder="مثلاً: حسابات افتتاحیه از جلد فلان کتاب یا برنامهٔ فلان وارد شده است" />
            </div>
          </FormSection>

          <FormSection title="دسترسی به استتمنت">
            <div className="entry-grid entry-grid-4">
              <div className="field"><label>دسترسی به حساب خود میدهید؟</label>
                <select className="select" value={f.statement_access} onChange={(e) => set("statement_access", e.target.value)}>
                  <option value="no">نه</option><option value="yes">بلی</option>
                </select>
              </div>
              <div className="field"><label>نام کاربری</label><input className="input ltr" disabled={!access} value={f.username} onChange={(e) => set("username", e.target.value)} /></div>
              <div className="field"><label>رمز عبور</label><input className="input ltr" type="password" disabled={!access} value={f.password} onChange={(e) => set("password", e.target.value)} /></div>
              <div className="field"><label>لینک استتمنت</label><input className="input ltr" readOnly value="http://www.sarafisoltani.com" style={{ fontSize: 10 }} /></div>
            </div>
          </FormSection>

          <FormSection title="احراز هویت و KYC">
            <div className="entry-grid entry-grid-4">
              <div className="field"><label>نوعیت کارت هویت</label>
                <select className="select" value={f.card_type} onChange={(e) => set("card_type", e.target.value)}>
                  <option value="">انتخاب</option><option value="passport">پاسپورت</option><option value="nic">تذکره</option>
                </select>
              </div>
              <div className="field"><label>شماره کارت هویت</label><input className="input ltr" value={f.card_number} onChange={(e) => set("card_number", e.target.value)} /></div>
              <div className="field"><label>تاریخ بعدی KYC</label><DatePicker className="input" value={f.kyc_expiry} onChange={(e) => set("kyc_expiry", e.target.value)} /></div>
              <div className="field"><label>هدف حساب</label><input className="input" value={f.goal_of_account} onChange={(e) => set("goal_of_account", e.target.value)} /></div>
              <div className="field"><label>شماره TIN</label><input className="input ltr" value={f.tin} onChange={(e) => set("tin", e.target.value)} /></div>
              <div className="field"><label>کتگوری خطر</label>
                <select className="select" value={f.danger_grade} onChange={(e) => set("danger_grade", e.target.value)}>
                  <option value="">انتخاب</option><option value="small">کم</option><option value="medium">متوسط</option><option value="big">بالا</option>
                </select>
              </div>
              <div className="field"><label>در لیست تعزیرات است؟</label>
                <select className="select" value={f.sanction_list} onChange={(e) => set("sanction_list", e.target.value)}>
                  <option value="no">نه</option><option value="yes">بلی</option>
                </select>
              </div>
              <div className="field"><label>ادرس نمایندگی</label><input className="input" placeholder="کابل یا دیگر" value={f.branch_address} onChange={(e) => set("branch_address", e.target.value)} /></div>
            </div>
          </FormSection>

          <FormSection title="اسناد و مدارک">
            <div className="entry-grid entry-grid-4">
              {fileField("attachment", "اپلود نمودن فایل")}
              {fileField("profile_img", "عکس مشتری")}
              {fileField("cnic_img", "کپی تذکره")}
              {fileField("signature_img", "کپی امضا")}
            </div>
          </FormSection>

          <FormSection title="موجودی قبلی برای انتقال حساب ها از کتاب به کامپیوتر">
            <div className="stmt-ob-date">
              <Field label="تاریخ حساب افتتاحیه">
                <DatePicker className="input ltr" value={openDate} onChange={(e) => setOpenDate(e.target.value)} />
              </Field>
              <span>همهٔ ردیف‌های افتتاحیهٔ این مشتری با همین تاریخ در استیتمنت ثبت می‌شوند.</span>
            </div>
            <div className="ms-open-table">
              <table className="table">
                <thead>
                  <tr><th>واحد پول</th><th>بنام</th><th>جمع</th></tr>
                </thead>
                <tbody>
                  {currencies.map((c: any) => {
                    const row = open[c.uid] || { debit: "", credit: "" };
                    const upd = (k: "debit" | "credit", v: string) =>
                      setOpen((o) => ({ ...o, [c.uid]: { ...row, [k]: v } }));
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

          <div className="ms-form-actions">
            <button className="btn btn-danger" onClick={() => navigate("/customers")}>لغو</button>
            <button className="btn btn-success" disabled={busy} onClick={submit}>
              {busy ? <span className="spinner light" /> : <Save size={15} />} ثبت
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
