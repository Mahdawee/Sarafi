import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { loadCustomersForPicker, useApp } from "../state/app";
import { useAsync, useDebounced } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { all, run } from "../db/database";
import { insertRow, nowSql, uid, updateRow } from "../db/util";
import { Confirm, CustomerPicker, DateText, Empty, Field, Loading, Modal, PageHead, SearchInput, useToast } from "../components/ui";
import { ColumnHider, ColumnMenu, ExportTools, SortTh, useColumnVisibility, useSortable } from "../components/DataTools";

type Cfg = {
  table: string; title: string; addTitle: string; prefix: string;
  columns: { key: string; label: string; type?: "customer" | "currency" | "file" | "date"; money?: boolean }[];
  fields: { key: string; label: string; type?: "customer" | "currency" | "file"; ltr?: boolean }[];
};

function configs(): Record<string, Cfg> {
  return {
  employees: {
    table: "employees", title: "لیست کارمندان", addTitle: "ثبت کارمند جدید", prefix: "EMP",
    columns: [
      { key: "name", label: "نام" }, { key: "last_name", label: "تخلص" }, { key: "address", label: "ادرس" },
      { key: "mobile", label: "موبایل" }, { key: "position", label: "بست" }, { key: "salary", label: "معاش ماهانه", money: true },
    ],
    fields: [
      { key: "name", label: "نام" }, { key: "last_name", label: "تخلص" }, { key: "address", label: "ادرس" },
      { key: "nic", label: "تذکره" }, { key: "mobile", label: "موبایل", ltr: true }, { key: "position", label: "بست" },
      { key: "parent", label: "نام پدر" }, { key: "currency", label: "کرنسی برای معاش", type: "currency" }, { key: "salary", label: "معاش", ltr: true },
      { key: "image", label: "عکس", type: "file" }, { key: "document", label: "سند", type: "file" },
    ],
  },
  shareholders: {
    table: "share_holders", title: "لیست سهم داران", addTitle: "ثبت سهم دار جدید", prefix: "SHR",
    columns: [
      { key: "name", label: "نام" }, { key: "last_name", label: "تخلص" }, { key: "address", label: "ادرس" },
      { key: "mobile", label: "موبایل" }, { key: "percentage", label: "سهم به فیصدی", money: true },
    ],
    fields: [
      { key: "name", label: "نام" }, { key: "last_name", label: "تخلص" }, { key: "address", label: "ادرس" },
      { key: "tazkira", label: "تذکره" }, { key: "mobile", label: "موبایل", ltr: true }, { key: "percentage", label: "سهم به فیصدی", ltr: true },
      { key: "image", label: "عکس", type: "file" }, { key: "document", label: "سند", type: "file" },
    ],
  },
  channels: {
    table: "channels", title: "لیست چینل های حوالجات", addTitle: "ایجاد چینل جدید", prefix: "CHN",
    columns: [
      { key: "name", label: "نام چینل" }, { key: "account_name", label: "صورت حساب چینل" },
      { key: "created_at", label: "تاریخ ایجاد شده", type: "date" },
    ],
    fields: [
      { key: "name", label: "نام" }, { key: "account", label: "مشتری", type: "customer" },
      { key: "hawala_1", label: "حواله را به مرکز ارسال کنید", ltr: true }, { key: "hawala_2", label: "ارسال حواله از مرکز", ltr: true },
      { key: "username", label: "یوزر نام", ltr: true }, { key: "password", label: "پاسورد", ltr: true },
      { key: "contact", label: "شماره تماس", ltr: true }, { key: "banner", label: "بنر", type: "file" },
    ],
  },
  partners: {
    table: "partners", title: "لیست شرکا", addTitle: "ثبت جدید", prefix: "PRT",
    columns: [{ key: "name", label: "نام" }],
    fields: [{ key: "name", label: "نام" }],
  },
  agents: {
    table: "agents", title: "فهرست نمایندگان", addTitle: "ثبت جدید", prefix: "AGT",
    columns: [{ key: "name", label: "نام" }],
    fields: [{ key: "name", label: "نام" }],
  },
  };
}

export default function Directory() {
  const { pathname } = useLocation();
  const slug = pathname.replace(/^\//, "").split("/")[0];
  const CONFIGS = configs();
  const cfg = CONFIGS[slug];
  const toast = useToast();
  const { currencies, revision, refresh, company, user } = useApp();
  const [q, setQ] = usePageMemory(`directory-${cfg?.table || "none"}.q`, "");
  const dq = useDebounced(q, 120);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [deleting, setDeleting] = useState<any>(null);
  const [customers, setCustomers] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState<Record<string, any>>({});

  const { data, loading, reload } = useAsync(
    async () => (cfg ? all<any>(`SELECT * FROM ${cfg.table} ORDER BY id DESC`) : []),
    [revision, slug]
  );

  useEffect(() => {
    if (!cfg) return;
    let alive = true;
    // از کش مشترک انتخاب‌گر مشتری استفاده می‌کنیم؛ کوئری کامل و تکراری لازم نیست.
    loadCustomersForPicker()
      .then((list) => { if (alive) setCustomers(list); })
      .catch(() => { if (alive) setCustomers([]); });
    return () => { alive = false; };
  }, [slug, revision]);

  const tableScope = useRef<HTMLDivElement>(null);
  const colLabels = ["شماره", ...(cfg?.columns ?? []).map((c) => c.label), "به ذریعه", "عملیه"];
  const cols = useColumnVisibility(`directory-${cfg?.table || "none"}`);
  const rows = useMemo(() => {
    const list = data || [];
    if (!dq.trim()) return list;
    const needle = dq.trim().toLowerCase();
    return list.filter((r: any) => Object.values(r).some((v) => String(v ?? "").toLowerCase().includes(needle)));
  }, [data, dq]);
  const sorted = useSortable<any>(rows);
  const customerNames = useMemo(() => new Map(customers.map((c: any) => [
    c.uid,
    `${c.firstname || ""} ${c.lastname || ""}`.trim() || c.name_full || "",
  ])), [customers]);

  if (!cfg) return null;

  const nameOf = (u: string) => {
    const name = customerNames.get(u);
    return name !== undefined ? name : u || "—";
  };

  function startAdd() {
    const init: Record<string, any> = {};
    cfg.fields.forEach((x) => { init[x.key] = ""; });
    if (slug === "channels") init.hawala_1 = "";
    setF(init); setEditing(null); setOpen(true);
  }
  function startEdit(row: any) { setF({ ...row }); setEditing(row); setOpen(true); }
  const set = (k: string, v: any) => setF((x) => ({ ...x, [k]: v }));

  async function submit() {
    if (!String(f.name || "").trim()) { toast.push("نام را وارد کنید", "error"); return; }
    setBusy(true);
    try {
      const data: Record<string, any> = { branch_id: f.branch_id || company.branchId || null };
      cfg.fields.forEach((x) => {
        data[x.key] = x.type === "customer" ? (f[x.key] || null) : (f[x.key] === "" ? null : f[x.key]);
      });
      if (slug === "channels") data.account_name = nameOf(f.account);
      if (editing) {
        await updateRow(cfg.table, editing.id, data);
        toast.push(`${cfg.title} به‌روز شد`);
      } else {
        await insertRow(cfg.table, {
          ...data, uid: uid(cfg.prefix), user_id: user?.uid || null, user_name: user?.name || null,
          created_at: nowSql(), import_query: "no",
        });
        toast.push(`${cfg.title} ثبت شد`);
      }
      setOpen(false); reload(); refresh();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setBusy(false); }
  }

  async function remove() {
    if (!deleting) return;
    try { await run(`DELETE FROM "${cfg.table}" WHERE uid=?`, [deleting.uid]); toast.push("حذف شد"); setDeleting(null); reload(); refresh(); }
    catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  return (
    <>
      <PageHead title={cfg.title} desc={`${cfg.title} — مطابق MasterSoft`}
        actions={<button className="btn btn-primary" onClick={startAdd}><Plus size={15} /> {cfg.addTitle}</button>} />
      <div className="card ms-simple-card">
        <div className="toolbar">
          <SearchInput value={q} onChange={setQ} placeholder="جستجو…" style={{ flex: 1, maxWidth: 320 }} />
          <span style={{ fontSize: 11, color: "var(--muted-2)", marginRight: "auto" }}>{rows.length} ریکارد</span>
          <ColumnMenu labels={colLabels} hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset} widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} />
          <ExportTools scopeRef={tableScope} filename={`directory-${cfg.table}`} title={cfg.title} />
        </div>
        {loading && !data ? <Loading /> : (
          <div className="table-wrap" ref={tableScope}><ColumnHider scopeRef={tableScope} hidden={cols.hidden} widths={cols.widths} />
            {rows.length ? (
              <table className="tbl">
                <thead>
                  <tr>
                    <th style={{ width: 55 }}>شماره</th>
                    {cfg.columns.map((c) => <SortTh key={c.key} label={c.label} col={c.key} sort={sorted.sort} onSort={sorted.toggle} />)}
                    <SortTh label="به ذریعه" col="user_name" sort={sorted.sort} onSort={sorted.toggle} />
                    <th style={{ width: 70 }}>عملیه</th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.rows.map((r: any, i: number) => (
                    <tr key={r.uid || r.id}>
                      <td>{i + 1}</td>
                      {cfg.columns.map((c) => (
                        <td key={c.key} className={c.money ? "ltr" : ""}>
                          {c.type === "date" ? <DateText value={r[c.key]} /> : c.key === "account_name" ? (r.account_name || nameOf(r.account)) : (r[c.key] ?? "—")}
                        </td>
                      ))}
                      <td>{r.user_name || "—"}</td>
                      <td>
                        <div className="tbl-act">
                          <button className="act" title="ویرایش" onClick={() => startEdit(r)}><Pencil size={11} /></button>
                          <button className="act danger" title="حذف" onClick={() => setDeleting(r)}><Trash2 size={11} /></button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <Empty title="ریکاردی وجود ندارد" desc="با دکمهٔ ثبت، اولین ریکارد را بسازید" />}
          </div>
        )}
      </div>

      <Modal open={open} onClose={() => setOpen(false)} title={editing ? `ویرایش — ${cfg.title}` : cfg.addTitle} size="lg"
        footer={<><button className="btn btn-gold" disabled={busy} onClick={submit}>{busy ? <span className="spinner light" /> : "ثبت"}</button><button className="btn btn-danger" onClick={() => setOpen(false)}>لغو</button></>}>
        <div className="entry-modal">
          <div className="entry-grid entry-grid-3">
            {cfg.fields.map((x) => (
              <Field key={x.key} label={x.label}>
                {x.type === "customer" ? (
                  <CustomerPicker customers={customers} value={f[x.key] || ""} onChange={(v) => set(x.key, v)} />
                ) : x.type === "currency" ? (
                  <select className="select" value={f[x.key] || ""} onChange={(e) => set(x.key, e.target.value)}>
                    <option value="">--انتخاب--</option>
                    {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
                  </select>
                ) : x.type === "file" ? (
                  <label className="ms-file">
                    <span>{f[x.key] || "No file chosen"}</span>
                    <input type="file" onChange={(e) => set(x.key, e.target.files?.[0]?.name || "")} />
                  </label>
                ) : (
                  <input className={`input ${x.ltr ? "ltr" : ""}`} value={f[x.key] || ""} onChange={(e) => set(x.key, e.target.value)} />
                )}
              </Field>
            ))}
          </div>
        </div>
      </Modal>

      <Confirm open={!!deleting} onClose={() => setDeleting(null)} onConfirm={remove} text="این ریکارد حذف شود؟" />
    </>
  );
}
