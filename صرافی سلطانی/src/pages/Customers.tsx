import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Eye, Pencil, UserPlus, X } from "lucide-react";
import { useApp } from "../state/app";
import { CustomerModal } from "../components/CustomerFormModal";
import { useAsync, useDebounced, useTablePageSize } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { customerList } from "../db/queries";
import {
  Empty, ErrorBox, Loading, PageHead, Pagination, SearchInput,
} from "../components/ui";
import { ColumnHider, ColumnMenu, ExportTools, SortTh, useColumnVisibility, useSortable } from "../components/DataTools";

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
