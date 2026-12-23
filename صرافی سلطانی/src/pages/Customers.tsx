import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Eye, Pencil, Plus, UserPlus, X } from "lucide-react";
import { useApp } from "../state/app";
import { t } from "../i18n/runtime";
import { useAsync, useDebounced, useTablePageSize } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { customerList } from "../db/queries";
import { insertRow, nowSql, uid, updateRow } from "../db/util";
import { customerAccountExists, getCompany, nextCustomerAccount } from "../db/accounting";
import {
  Empty, ErrorBox, Field, Loading, Modal, PageHead, Pagination, SearchInput, useToast,
  DatePicker,
} from "../components/ui";
import { ColumnHider, ColumnMenu, ExportTools, SortTh, useColumnVisibility, useSortable } from "../components/DataTools";
import { num } from "../lib/format";
import { customerTypeOptions, isRepCustomerType } from "../lib/customerTypes";

const FILTER_TYPES = [
  { value: "customer", label: "مشتریان (حقیقی و حکمی)" },
  { value: "temporary", label: "مشتریان موقت" },
  { value: "sarafy", label: "حساب‌های صرافی" },
  { value: "bank", label: "حساب‌های بانکی" },
  { value: "branch", label: "نمایندگی حواله‌جات" },
  { value: "employee", label: "کارمندان" },
  { value: "expense", label: "حساب‌های مصرف" },
];

export default function Customers() {
  const { revision, refresh, company } = useApp();
  const toast = useToast();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const initialType = params.get("type") || (params.get("temp") === "1" ? "temporary" : "");
  const [q, setQ] = usePageMemory("customers.q", params.get("q") || "", { reset: params.has("q") });
  const dq = useDebounced(q);
  const [type, setType] = usePageMemory("customers.type", initialType, { reset: params.has("type") || params.has("temp") });
  const [page, setPage] = usePageMemory("customers.page", 1);
  const [pageSize, setPageSize] = useTablePageSize();
  const tableScope = useRef<HTMLDivElement>(null);
  const colLabels = ["#", "نام", "نام خانوادگی", "موبایل", "حساب", "آدرس", "استیتمنت", "اسکان شعبت", "By", "عمل"];
  const cols = useColumnVisibility("customers");
  const [open, setOpen] = useState(params.get("new") === "1");
  const [editing, setEditing] = useState<any>(null);

  useEffect(() => { if (params.get("q")) { setQ(params.get("q")!); setPage(1); } }, [params]);
  useEffect(() => { if (params.get("new") === "1") setOpen(true); }, [params]);
  useEffect(() => {
    // بدون پارامتر نوع، حافظهٔ صفحه باید دست‌نخورده بماند.
    if (!params.has("type") && !params.has("temp")) return;
    setType(params.get("type") || (params.get("temp") === "1" ? "temporary" : ""));
    setPage(1);
  }, [params]);

  function changeType(v: string) {
    setType(v);
    setPage(1);
    const next = new URLSearchParams(params);
    if (v) next.set("type", v); else next.delete("type");
    next.delete("temp");
    setParams(next, { replace: true });
  }

  const { data, loading, error, reload } = useAsync(
    () => customerList({ q: dq, type, page, pageSize }),
    [dq, type, page, pageSize, revision]
  );
  const sorted = useSortable<any>(data?.rows || []);

  return (
    <>
      <PageHead title="فهرست مشتریان" desc="مدیریت حساب‌ها، اطلاعات هویتی و مانده‌ها"
        actions={<button className="btn ms-teal-btn" onClick={() => setOpen(true)}><UserPlus size={16} /> ثبت مشتری جدید</button>} />
      <div className="card">
        <div className="toolbar">
          <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="نام، شماره حساب، تلیفون یا کد مشتری…" style={{ flex: 1, minWidth: 220 }} />
          <select className="select" value={type} onChange={(e) => changeType(e.target.value)} style={{ width: 210 }}>
            <option value="">همه انواع حساب</option>
            {FILTER_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
          <ColumnMenu labels={colLabels} hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset} widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} />
          <ExportTools scopeRef={tableScope} filename="customers" title="مشتریان" />
          {(q || type) && <button className="btn btn-sm btn-ghost" onClick={() => { setQ(""); changeType(""); }}><X size={13} /> پاک کردن</button>}
          <div style={{ marginRight: "auto", fontSize: 10.5, color: "var(--muted-2)" }}>مانده‌ها به دالر معادل‌سازی شده‌اند</div>
        </div>
        {error && <ErrorBox error={error} onRetry={reload} />}
        {loading && !data ? <Loading /> : data ? (
          <>
            <ColumnHider scopeRef={tableScope} hidden={cols.hidden} widths={cols.widths} />
            <div className="table-wrap" ref={tableScope}>
              {data.rows.length ? (
                <table className="tbl ms-teal-table">
                  <thead>
                    <tr>
                      <th style={{ width: 45 }}>#</th>
                      <SortTh label="نام" col="firstname" sort={sorted.sort} onSort={sorted.toggle} />
                      <SortTh label="نام خانوادگی" col="lastname" sort={sorted.sort} onSort={sorted.toggle} />
                      <SortTh label="موبایل" col="phone" sort={sorted.sort} onSort={sorted.toggle} />
                      <SortTh label="حساب" col="account" sort={sorted.sort} onSort={sorted.toggle} />
                      <SortTh label="آدرس" col="address" sort={sorted.sort} onSort={sorted.toggle} />
                      <th style={{ width: 80 }}>استتمنت</th>
                      <th style={{ width: 100 }}>اسکان شعبت</th>
                      <th>By</th>
                      <th style={{ width: 105 }}>عمل</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sorted.rows.map((c, i) => (
                      <tr key={c.uid} onDoubleClick={() => navigate(`/customers/${c.uid}`)}>
                        <td>{(page - 1) * pageSize + i + 1}</td>
                        <td style={{ fontWeight: 700 }}>{c.firstname || "—"}</td>
                        <td>{c.lastname || c.business_name || "—"}</td>
                        <td dir="ltr" style={{ textAlign: "right" }}>{c.phone || "—"}</td>
                        <td><span className="chip gray" dir="ltr">{c.account ?? "—"}</span></td>
                        <td style={{ maxWidth: 280, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={c.address || ""}>{c.address || "—"}</td>
                        <td>
                          <button className="act" title="استیتمنت" onClick={() => navigate(`/customers/${c.uid}`)}><Eye /></button>
                        </td>
                        <td style={{ fontSize: 10.5 }}>{c.branch_address || "—"}</td>
                        <td style={{ fontSize: 10.5, color: "var(--muted)" }}>{c.user_name || "—"}</td>
                        <td>
                          <div className="tbl-act">
                            <button className="act" title="پروفایل" onClick={() => navigate(`/customers/${c.uid}`)}><Eye /></button>
                            <button className="act" title="ویرایش" onClick={() => setEditing(c)}><Pencil /></button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <Empty title="مشتری پیدا نشد" desc="جستجو را تغییر دهید یا مشتری جدید بسازید" />}
            </div>
            <Pagination page={page} pages={data.pages} total={data.total} onPage={setPage} label="مشتری" pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(1); }} />
          </>
        ) : null}
      </div>

      <CustomerModal open={open} onClose={() => setOpen(false)} onSaved={() => { reload(); refresh(); }} branchId={company.branchId} />
      <CustomerModal open={!!editing} onClose={() => setEditing(null)} initial={editing} onSaved={() => { reload(); refresh(); }} branchId={company.branchId} />
    </>
  );
}

export function CustomerModal({ open, onClose, onSaved, branchId, initial }: {
  open: boolean; onClose: () => void; onSaved: () => void; branchId?: string; initial?: any;
}) {
  const TYPES = customerTypeOptions(initial?.type);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState<any>({
    firstname: "", lastname: "", phone: "", whatsapp: "", email: "", address: "", account: "",
    type: "customer", type_h_k: "h", tazkira: "", father_name: "", job: "", source_of_income: "",
    monthly_income: "", goal_of_account: "", danger_grade: "low", is_temporary: "no",
    statement_access: "no", business_name: "", customer_type: "regular", tin: "", business_license: "",
    type_of_activity: "", business_phone: "", office_number: "", no_of_shareholders: "", position: "",
    card_type: "", card_number: "", jawaz: "", jawaz_issue_date: "", jawaz_expiry_date: "",
    business_created_date: "", business_start_date: "", kyc_expiry: "", sanction_list: "no",
    pep: "no", sanctioned: "no", political_person: "no", shareholders: "",
    status: "active", bussines_issue_date: "", bussines_expiry_date: "",
  });
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));

  useEffect(() => {
    if (!open) return;
    if (initial) {
      setF({ ...f, ...initial });
      return;
    }
    setF({
      firstname: "", lastname: "", phone: "", whatsapp: "", email: "", address: "", account: "",
      type: "customer", type_h_k: "h", tazkira: "", father_name: "", job: "", source_of_income: "",
      monthly_income: "", goal_of_account: "", danger_grade: "low", is_temporary: "no",
      statement_access: "no", notes: "",
    });
    let alive = true;
    nextCustomerAccount().then((n) => {
      if (alive) setF((x: any) => (String(x.account || "").trim() ? x : { ...x, account: n }));
    }).catch(() => { /* ثبت دستی هم ممکن است */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function submit() {
    if (!f.firstname.trim() && !f.lastname.trim()) { toast.push("نام مشتری را وارد کنید", "error"); return; }
    let account = String(f.account || "").trim();
    if (!account && !initial?.uid) {
      try { account = await nextCustomerAccount(); } catch { /* پایین گزارش می‌شود */ }
      if (account) set("account", account);
    }
    if (!account && !initial?.uid) { toast.push("نمبر حساب مشتری را وارد کنید", "error"); return; }
    if (account && (await customerAccountExists(account, initial?.uid))) {
      toast.push(t("نمبر حساب {{0}} قبلاً برای مشتری دیگری ثبت شده است", [account]), "error");
      return;
    }
    setBusy(true);
    try {
      const name = `${f.firstname} ${f.lastname}`.trim();
      const c = await getCompany();
      const data: Record<string, any> = {
        branch_id: initial?.branch_id || branchId || c.branchId || null,
        firstname: f.firstname, lastname: f.lastname,
        phone: f.phone, whatsapp: f.whatsapp, email: f.email, address: f.address,
        account: num(account) || null,
        type: f.type, type_h_k: f.type_h_k,
        tazkira: f.tazkira, father_name: f.father_name, job: f.job,
        source_of_income: f.source_of_income, monthly_income: f.monthly_income,
        goal_of_account: f.goal_of_account, danger_grade: f.danger_grade,
        is_temporary: f.is_temporary, statement_access: f.statement_access,
        business_name: f.business_name, customer_type: f.customer_type, tin: f.tin,
        business_license: f.business_license, type_of_activity: f.type_of_activity,
        business_phone: f.business_phone, office_number: f.office_number,
        no_of_shareholders: f.no_of_shareholders, position: f.position,
        card_type: f.card_type, card_number: f.card_number, jawaz: f.jawaz,
        jawaz_issue_date: f.jawaz_issue_date || null, jawaz_expiry_date: f.jawaz_expiry_date || null,
        business_created_date: f.business_created_date || null, business_start_date: f.business_start_date || null,
        kyc_expiry: f.kyc_expiry || null, sanction_list: f.sanction_list,
        pep: f.pep, sanctioned: f.sanctioned, political_person: f.political_person,
        shareholders: f.shareholders, bussines_issue_date: f.bussines_issue_date || null,
        bussines_expiry_date: f.bussines_expiry_date || null,
        // نوعیت نمایندگی حواله‌جات در Mastersoft با is_customer=yes شناخته
        // می‌شود؛ در ویرایش فقط همین پرچم را با نوعیت هماهنگ می‌کنیم و بقیهٔ
        // حساب‌ها را دست‌نخورده نگه می‌داریم.
        is_customer: isRepCustomerType(f.type) ? "yes"
          : (isRepCustomerType(initial?.type) ? "no" : (initial?.is_customer ?? "no")),
        built_in: initial?.built_in || "no",
        is_safe_equalance: initial?.is_safe_equalance || "no",
        status: initial?.status || "active",
      };
      if (initial?.uid) {
        await updateRow("customers", initial.id, data);
        toast.push(`مشتری «${name}» ویرایش شد`);
      } else {
        await insertRow("customers", {
          ...data, uid: uid("CUS"), created_at: nowSql(), import_query: "no",
        });
        toast.push(`مشتری «${name}» ساخته شد`);
      }
      onSaved(); onClose();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={onClose} size="lg" title={initial ? "ویرایش مشتری" : "ثبت مشتری جدید"} sub="اطلاعات هویتی و KYC"
      footer={<><button className="btn btn-primary" disabled={busy} onClick={submit}>{busy ? <span className="spinner light" /> : <Plus size={15} />} ذخیرهٔ مشتری</button><button className="btn" onClick={onClose}>انصراف</button></>}>
      <div className="section-title">اطلاعات اصلی</div>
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
          {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select></Field>
        <Field label="نوعیت مشتری"><select className="select" value={f.customer_type} onChange={(e) => set("customer_type", e.target.value)}>
          <option value="regular">عادی</option><option value="temporary">موقت</option><option value="vip">ویژه</option>
        </select></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="حقیقی / حقوقی"><select className="select" value={f.type_h_k} onChange={(e) => set("type_h_k", e.target.value)}>
          <option value="h">حقیقی</option><option value="k">حقوقی</option>
        </select></Field>
        <Field label="درجهٔ خطر"><select className="select" value={f.danger_grade} onChange={(e) => set("danger_grade", e.target.value)}>
          <option value="low">کم</option><option value="medium">متوسط</option><option value="high">بلند</option>
        </select></Field>
        <Field label="تاریخ ختم KYC"><DatePicker className="input" value={f.kyc_expiry} onChange={(e) => set("kyc_expiry", e.target.value)} /></Field>
      </div>
      <Field label="آدرس" style={{ marginBottom: 12 }}><input className="input" value={f.address} onChange={(e) => set("address", e.target.value)} /></Field>

      <div className="section-title">اطلاعات هویتی (KYC)</div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="نمبر تذکره"><input className="input ltr" value={f.tazkira} onChange={(e) => set("tazkira", e.target.value)} /></Field>
        <Field label="نام پدر"><input className="input" value={f.father_name} onChange={(e) => set("father_name", e.target.value)} /></Field>
        <Field label="وظیفه / سمت"><input className="input" value={f.position || f.job} onChange={(e) => { set("position", e.target.value); set("job", e.target.value); }} /></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="شماره جواز"><input className="input ltr" value={f.jawaz} onChange={(e) => set("jawaz", e.target.value)} /></Field>
        <Field label="تاریخ صدور جواز"><DatePicker className="input" value={f.jawaz_issue_date} onChange={(e) => set("jawaz_issue_date", e.target.value)} /></Field>
        <Field label="تاریخ ختم جواز"><DatePicker className="input" value={f.jawaz_expiry_date} onChange={(e) => set("jawaz_expiry_date", e.target.value)} /></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="منبع عاید"><input className="input" value={f.source_of_income} onChange={(e) => set("source_of_income", e.target.value)} placeholder="تجارت / معاش / زراعت" /></Field>
        <Field label="عاید ماهانه"><input className="input ltr" value={f.monthly_income} onChange={(e) => set("monthly_income", e.target.value)} /></Field>
        <Field label="هدف از حساب"><input className="input" value={f.goal_of_account} onChange={(e) => set("goal_of_account", e.target.value)} /></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="شخص سیاسی (PEP)"><select className="select" value={f.pep} onChange={(e) => set("pep", e.target.value)}><option value="no">خیر</option><option value="yes">بلی</option></select></Field>
        <Field label="در لیست تحریم"><select className="select" value={f.sanction_list} onChange={(e) => { set("sanction_list", e.target.value); set("sanctioned", e.target.value); }}><option value="no">خیر</option><option value="yes">بلی</option></select></Field>
        <Field label="سهام‌داران"><input className="input" value={f.shareholders} onChange={(e) => set("shareholders", e.target.value)} /></Field>
      </div>

      <div className="section-title">معلومات تجارت</div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="شماره جواز تجارت"><input className="input ltr" value={f.business_license} onChange={(e) => set("business_license", e.target.value)} /></Field>
        <Field label="شماره TIN"><input className="input ltr" value={f.tin} onChange={(e) => set("tin", e.target.value)} /></Field>
        <Field label="نوعیت فعالیت"><input className="input" value={f.type_of_activity} onChange={(e) => set("type_of_activity", e.target.value)} /></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="تلیفون دفتر"><input className="input ltr" value={f.business_phone} onChange={(e) => set("business_phone", e.target.value)} /></Field>
        <Field label="شماره دفتر"><input className="input ltr" value={f.office_number} onChange={(e) => set("office_number", e.target.value)} /></Field>
        <Field label="تعداد سهام‌داران"><input className="input ltr" value={f.no_of_shareholders} onChange={(e) => set("no_of_shareholders", e.target.value)} /></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="تاریخ ثبت تجارت"><DatePicker className="input" value={f.business_created_date} onChange={(e) => set("business_created_date", e.target.value)} /></Field>
        <Field label="تاریخ صدور جواز تجارت"><DatePicker className="input" value={f.bussines_issue_date} onChange={(e) => set("bussines_issue_date", e.target.value)} /></Field>
        <Field label="تاریخ ختم جواز تجارت"><DatePicker className="input" value={f.bussines_expiry_date} onChange={(e) => set("bussines_expiry_date", e.target.value)} /></Field>
      </div>

      <div className="section-title">معلومات بانکی و دسترسی</div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="نوعیت کارت"><input className="input" value={f.card_type} onChange={(e) => set("card_type", e.target.value)} /></Field>
        <Field label="شماره کارت"><input className="input ltr" value={f.card_number} onChange={(e) => set("card_number", e.target.value)} /></Field>
        <Field label="وضعیت حساب"><select className="select" value={f.status || "active"} onChange={(e) => set("status", e.target.value)}><option value="active">فعال</option><option value="inactive">غیرفعال</option></select></Field>
      </div>
      <div className="grid grid-2">
        <Field label="نوعیت دائمی / موقت"><select className="select" value={f.is_temporary} onChange={(e) => set("is_temporary", e.target.value)}>
          <option value="no">دائمی</option><option value="yes">موقت</option>
        </select></Field>
        <Field label="دسترسی به استیتمنت آنلاین"><select className="select" value={f.statement_access} onChange={(e) => set("statement_access", e.target.value)}>
          <option value="no">بدون دسترسی</option><option value="yes">فعال</option>
        </select></Field>
      </div>
    </Modal>
  );
}
