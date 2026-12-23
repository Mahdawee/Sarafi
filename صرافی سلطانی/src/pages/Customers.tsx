import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Eye, GitMerge, Pencil, UserPlus, X } from "lucide-react";
import { loadCustomersForPicker, useApp } from "../state/app";
import { CustomerModal } from "../components/CustomerFormModal";
import { useAsync, useDebounced, useTablePageSize } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { customerList } from "../db/queries";
import { mergeTemporaryCustomers } from "../db/customerLifecycle";
import {
  CustomerPicker, Empty, ErrorBox, Loading, Modal, PageHead, Pagination, SearchInput, useToast,
} from "../components/ui";
import { ColumnHider, ColumnMenu, ExportTools, SortTh, useColumnVisibility, useSortable } from "../components/DataTools";

const FILTER_TYPES = [
  { value: "customer", label: "مشتریان (حقیقی و حکمی)" },
  { value: "sarafy", label: "حساب‌های صرافی" },
  { value: "bank", label: "حساب‌های بانکی" },
  { value: "branch", label: "نمایندگی حواله‌جات" },
  { value: "employee", label: "کارمندان" },
  { value: "expense", label: "حساب‌های مصرف" },
];

type CustomerScope = "permanent" | "temporary" | "archived" | "all";

const SCOPES: { value: CustomerScope; label: string }[] = [
  { value: "permanent", label: "دائمی" },
  { value: "temporary", label: "متفرقه" },
  { value: "archived", label: "آرشیو" },
  { value: "all", label: "همه" },
];

function customerKind(c: any): { label: string; cls: string } {
  if (String(c.status || "active") === "archived") return { label: "آرشیو", cls: "gray" };
  if (String(c.is_temporary || "") === "yes") return { label: "متفرقه", cls: "amber" };
  if (String(c.status || "active") === "inactive") return { label: "غیرفعال", cls: "gray" };
  return { label: "دائم", cls: "green" };
}

function MergeCustomerModal({ source, onClose, onDone }: {
  source: any; onClose: () => void; onDone: () => void;
}) {
  const { data: customers } = useAsync(() => loadCustomersForPicker(), [], {});
  const toast = useToast();
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const notCustomer = new Set(["bank", "sarafy", "sarafi", "branch", "rep", "company", "expense", "employee"]);
  const options = (customers || []).filter((c: any) =>
    c.uid !== source?.uid
    && String(c.status || "active") !== "archived"
    && String(c.built_in || "no") !== "yes"
    && !notCustomer.has(String(c.type || ""))
  );
  async function merge() {
    if (!target || busy) return;
    setBusy(true);
    try {
      const res = await mergeTemporaryCustomers(target, source.uid);
      toast.push(`ادغام انجام شد؛ ${res.moved.toLocaleString("fa-AF")} ارز منتقل و حساب تکراری آرشیو شد`);
      onDone();
      onClose();
    } catch (e: any) {
      toast.push(String(e?.message || e), "error");
    } finally { setBusy(false); }
  }
  return (
    <Modal open={!!source} onClose={onClose} title="ادغام مشتری متفرقه" size="lg"
      footer={<>
        <button className="btn btn-primary" disabled={!target || busy} onClick={merge}>
          {busy ? <span className="spinner light" /> : <GitMerge size={15} />} ادغام و انتقال مانده
        </button>
        <button className="btn" onClick={onClose}>انصراف</button>
      </>}>
      <div className="notice warn" style={{ marginBottom: 12 }}>
        {`حساب «${source?.name_full || source?.firstname || "—"}» به حساب انتخاب‌شده منتقل می‌شود. استیتمنت هر دو حساب پاک نمی‌شود؛ فقط حساب تکراری آرشیو می‌گردد.`}
      </div>
      <div className="field">
        <label>حساب اصلی / مقصد</label>
        <CustomerPicker customers={options} value={target} onChange={setTarget} allowEmpty={false} />
      </div>
      <div style={{ marginTop: 10, fontSize: 11, color: "var(--muted-2)" }}>
        {"فقط حساب‌های فعال (دائم یا متفرقه) برای مقصد نمایش داده می‌شوند. اگر دو نفر با نام مشابه دارید، حتماً تلیفون و نمبر حساب را مقایسه کنید."}
      </div>
    </Modal>
  );
}

export default function Customers() {
  const { revision, refresh, company, user } = useApp();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const rawType = params.get("type") || "";
  const initialType = rawType === "temporary" ? "" : rawType;
  const initialScope: CustomerScope = (params.get("scope") as CustomerScope)
    || (rawType === "temporary" || params.get("temp") === "1" ? "temporary" : "permanent");
  const [q, setQ] = usePageMemory("customers.q", params.get("q") || "", { reset: params.has("q") });
  const dq = useDebounced(q);
  const [type, setType] = usePageMemory("customers.type", initialType, { reset: params.has("type") || params.has("temp") });
  const [scope, setScope] = usePageMemory<CustomerScope>("customers.scope", initialScope, { reset: params.has("scope") || params.has("type") || params.has("temp") });
  const [page, setPage] = usePageMemory("customers.page", 1);
  const [pageSize, setPageSize] = useTablePageSize();
  const tableScope = useRef<HTMLDivElement>(null);
  const colLabels = ["#", "نام", "نام خانوادگی", "موبایل", "حساب", "آدرس", "استیتمنت", "اسکان شعبت", "By", "عمل"];
  const cols = useColumnVisibility("customers");
  const [open, setOpen] = useState(params.get("new") === "1");
  const [editing, setEditing] = useState<any>(null);
  const [merging, setMerging] = useState<any>(null);
  const canMerge = user?.role === "admin" || user?.role === "manager";

  useEffect(() => { if (params.get("q")) { setQ(params.get("q")!); setPage(1); } }, [params]);
  useEffect(() => { if (params.get("new") === "1") setOpen(true); }, [params]);
  useEffect(() => {
    // بدون پارامتر نوع، حافظهٔ صفحه باید دست‌نخورده بماند.
    if (!params.has("type") && !params.has("temp")) return;
    const t = params.get("type") || "";
    setType(t === "temporary" ? "" : t);
    setScope((params.get("scope") as CustomerScope) || (t === "temporary" || params.get("temp") === "1" ? "temporary" : "permanent"));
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

  function changeScope(v: CustomerScope) {
    setScope(v);
    setPage(1);
    const next = new URLSearchParams(params);
    if (v === "permanent") next.delete("scope"); else next.set("scope", v);
    next.delete("temp");
    if (v === "temporary" || next.get("type") === "temporary") next.delete("type");
    setParams(next, { replace: true });
  }

  const effectiveScope: CustomerScope = dq.trim() ? "all" : scope;
  const { data, loading, error, reload } = useAsync(
    () => customerList({ q: dq, type, scope: effectiveScope, page, pageSize }),
    [dq, type, effectiveScope, page, pageSize, revision]
  );
  const sorted = useSortable<any>(data?.rows || []);

  return (
    <>
      <PageHead title="فهرست مشتریان" desc="مدیریت حساب‌ها، اطلاعات هویتی و مانده‌ها"
        actions={<button className="btn ms-teal-btn" onClick={() => setOpen(true)}><UserPlus size={16} /> ثبت مشتری جدید</button>} />
      <div className="card">
        <div className="seg customer-scope-tabs" role="tablist" aria-label="نوع مشتری">
          {SCOPES.map((sc) => (
            <button key={sc.value} role="tab" aria-selected={scope === sc.value}
              className={scope === sc.value ? "active" : ""} onClick={() => changeScope(sc.value)}>
              {sc.label}
            </button>
          ))}
        </div>
        {dq.trim() && (
          <div className="customer-search-hint">جستجو در همهٔ مشتریان انجام می‌شود: دائم، متفرقه و آرشیو — برچسب هر ردیف را ببینید.</div>
        )}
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
                        <td style={{ fontWeight: 700 }}>
                          {c.firstname || "—"}{" "}
                          <span className={`chip ${customerKind(c).cls}`}>{customerKind(c).label}</span>
                        </td>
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
                            {canMerge && String(c.is_temporary || "") === "yes" && String(c.status || "active") !== "archived" && (
                              <button className="act" title="ادغام با حساب دیگر" onClick={() => setMerging(c)}><GitMerge /></button>
                            )}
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
      <MergeCustomerModal source={merging} onClose={() => setMerging(null)} onDone={() => { reload(); refresh(); }} />
    </>
  );
}
