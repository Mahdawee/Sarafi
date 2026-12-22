import { useEffect, useMemo, useRef, useState } from "react";
import { Landmark, PiggyBank, Plus, Scale, Trash2, TrendingUp } from "lucide-react";
import { useApp } from "../state/app";
import { useAsync } from "../lib/hooks";
import { usePageMemory } from "../lib/pageMemory";
import { all, run, scalar } from "../db/database";
import { toUsd } from "../db/accounting";
import { insertRow, nowSql, uid, num } from "../db/util";
import { DatePicker, DateText, Empty, Field, Loading, Modal, PageHead, Tabs, useToast } from "../components/ui";
import { fmt } from "../lib/format";
import { todaySql } from "../db/util";
import { type Currency } from "../db/accounting";
import { ColumnHider, ColumnMenu, useColumnVisibility } from "../components/DataTools";

function accountTabs() {
  return [
    { id: "capital", label: "سرمایه" },
    { id: "liabilities", label: "بدهی‌ها" },
    { id: "assets", label: "دارایی‌ها" },
    { id: "taxes", label: "مالیات" },
  ];
}

export default function Accounts() {
  const TABS = accountTabs();
  const { currencies, revision, refresh, company } = useApp();
  const toast = useToast();
  const [tab, setTab] = usePageMemory("accounts.tab", "capital");
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<any>(null);
  const [catOpen, setCatOpen] = useState(false);
  const tableScope = useRef<HTMLDivElement>(null);
  const cols = useColumnVisibility(`accounts-${tab}`);
  const colLabels = tab === "assets"
    ? ["تاریخ", "نام دارایی", "نوعیت", "شاخه", "مبلغ", "ارز", "شرح", "معادل دالر", "عملیات"]
    : ["تاریخ", "شاخه", "مبلغ", "ارز", "شرح", "معادل دالر", "عملیات"];

  const { data, loading, reload } = useAsync(async () => {
    const tables = ["capital", "liabilities", "assets", "taxes"];
    const out: Record<string, any[]> = {};
    for (const t of tables) out[t] = await all<any>(`SELECT * FROM "${t}" ORDER BY event_date DESC, id DESC`);
    const cats: Record<string, string[]> = {};
    for (const t of tables) {
      const rs = await all<any>(`SELECT name FROM ${t}_categories ORDER BY id`);
      cats[t] = rs.map((r) => String(r.name)).filter(Boolean);
    }
    return { out, cats };
  }, [revision]);

  const cmap = useMemo(() => new Map(currencies.map((c: Currency) => [c.uid, c])), [currencies]);
  const total = (rows: any[] = []) => rows.reduce((s, r) => s + toUsd(num(r.amount), cmap.get(r.currency)), 0);

  const rows = data?.out[tab] || [];

  async function remove() {
    if (!deleting) return;
    try {
      await run(`DELETE FROM "${tab}" WHERE uid=?`, [deleting.uid]);
      toast.push("ردیف حذف شد"); setDeleting(null); reload(); refresh();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  return (
    <>
      <PageHead title="سرمایه، بدهی، دارایی و مالیه" desc="مدیریت اجزای ترازنامه"
        actions={<><ColumnMenu labels={colLabels} hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset}
          widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} />
          <button className="btn" onClick={() => setCatOpen(true)}>شاخه‌ها</button><button className="btn btn-primary" onClick={() => setOpen(true)}><Plus size={16} /> ردیف جدید</button></>} />

      <div className="grid grid-4" style={{ marginBottom: 16 }}>
        {[{ id: "capital", label: "سرمایه", icon: PiggyBank, color: "var(--green)" },
          { id: "liabilities", label: "بدهی‌ها", icon: Scale, color: "var(--red)" },
          { id: "assets", label: "دارایی‌ها", icon: Landmark, color: "var(--blue)" },
          { id: "taxes", label: "مالیات", icon: TrendingUp, color: "var(--amber)" }].map((s) => (
          <button key={s.id} className="stat" style={{ textAlign: "right", cursor: "pointer", borderColor: tab === s.id ? "var(--gold)" : "var(--line)" }} onClick={() => setTab(s.id)}>
            <div className="icon" style={{ background: "var(--paper)", color: s.color }}><s.icon /></div>
            <div className="label">{s.label}</div>
            <div className="value" dir="ltr">${fmt(total(data?.out[s.id]))}</div>
            <div className="foot">{fmt(total(data?.out[s.id]))} <small>معادل دالر</small></div>
          </button>
        ))}
      </div>

      <div className="card">
        <div className="card-head" style={{ paddingBottom: 0, borderBottom: 0 }}>
          <Tabs tabs={TABS} value={tab} onChange={setTab} />
        </div>
        {loading ? <Loading /> : (
          <div className="table-wrap" ref={tableScope}>
            <ColumnHider scopeRef={tableScope} hidden={cols.hidden} widths={cols.widths} />
            {rows.length ? (
              <table className="tbl" data-span-managed="1">
                <thead>
                  <tr>
                    <th>تاریخ</th>
                    {tab === "assets" ? <><th>نام دارایی</th><th>نوعیت</th><th>شاخه</th></> : <th>شاخه</th>}
                    <th className="ltr">مبلغ</th><th>ارز</th><th>شرح</th><th className="ltr">معادل دالر</th><th>عملیات</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.uid}>
                      <td><DateText value={r.event_date} /></td>
                      {tab === "assets" ? <><td style={{ fontWeight: 700 }}>{r.name || "—"}</td><td>{r.type || "—"}</td><td>{r.category || "—"}</td></>
                        : <td><span className="chip gray">{r.category_name || r.category || "—"}</span></td>}
                      <td className="ltr money">{fmt(r.amount ?? r.rate)}</td>
                      <td style={{ fontSize: 11 }}>{cmap.get(r.currency)?.name || r.currency_name || "—"}</td>
                      <td style={{ fontSize: 11, color: "var(--muted)" }}>{r.details || "—"}</td>
                      <td className="ltr">${fmt(toUsd(num(r.amount ?? r.rate), cmap.get(r.currency)))}</td>
                      <td><button className="icon-x" onClick={() => setDeleting(r)}><Trash2 size={14} /></button></td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    {(() => {
                      const headCols = tab === "assets" ? 4 : 2;
                      const totalCol = tab === "assets" ? 7 : 5;
                      const span = Array.from({ length: headCols }, (_, i) => i).filter((i) => !cols.hidden.includes(i)).length;
                      return (
                        <>
                          {span > 0 && <td colSpan={span}>جمع</td>}
                          {colLabels.slice(headCols).map((_, k) => {
                            const i = headCols + k;
                            if (cols.hidden.includes(i)) return null;
                            if (i === totalCol) return <td key={i} className="ltr">${fmt(total(rows))}</td>;
                            return <td key={i} />;
                          })}
                        </>
                      );
                    })()}
                  </tr>
                </tfoot>
              </table>
            ) : <Empty title="ردیفی ثبت نشده" desc="با دکمهٔ ردیف جدید شروع کنید" />}
          </div>
        )}
      </div>

      <AddModal open={open} onClose={() => setOpen(false)} tab={tab} currencies={currencies} company={company}
        cats={data?.cats?.[tab] || []} onSaved={() => { reload(); refresh(); }} />
      <ConfirmDelete row={deleting} onClose={() => setDeleting(null)} onConfirm={remove} tab={tab} />
      <CategoryModal open={catOpen} tab={tab} onClose={() => setCatOpen(false)} />
    </>
  );
}

function ConfirmDelete({ row, onClose, onConfirm, tab }: any) {
  const TABS = accountTabs();
  return (
    <Modal open={!!row} onClose={onClose} title="حذف ردیف"
      footer={<><button className="btn btn-danger" onClick={onConfirm}><Trash2 size={14} /> حذف</button><button className="btn" onClick={onClose}>انصراف</button></>}>
      <div>آیا از حذف این ردیف {TABS.find((t) => t.id === tab)?.label} مطمئن هستید؟</div>
    </Modal>
  );
}

function AddModal({ open, onClose, tab, currencies, cats, onSaved, company }: any) {
  const TABS = accountTabs();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState<any>({ date: todaySql(), category: "", name: "", type: "ثابت", currency: currencies[0]?.uid || "", amount: "", rate: "", details: "" });
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));

  useEffect(() => {
    if (open) setF((x: any) => ({ ...x, date: todaySql(), amount: "", rate: "", details: "", name: "", category: cats?.[0] || x.category }));
  }, [open, cats]);

  async function submit() {
    setBusy(true);
    try {
      const base = {
        uid: uid(tab === "assets" ? "AST" : tab === "capital" ? "CAP" : tab === "liabilities" ? "LIB" : "TAX"),
        branch_id: company.branchId || null, event_date: f.date, currency: f.currency,
        currency_name: currencies.find((c: any) => c.uid === f.currency)?.name,
        currency_symbol: currencies.find((c: any) => c.uid === f.currency)?.symbol,
        details: f.details, created_at: nowSql(), import_query: "no",
      };
      if (tab === "assets") {
        await insertRow("assets", { ...base, name: f.name, type: f.type, category: f.category, rate: num(f.rate) || num(f.amount), kahish_rate: 0 });
      } else if (tab === "taxes" || tab === "liabilities" || tab === "capital") {
        await insertRow(tab, { ...base, category: f.category, category_name: f.category, amount: num(f.amount) });
      }
      toast.push("ردیف ثبت شد"); onSaved(); onClose();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setBusy(false); }
  }

  const label = TABS.find((t) => t.id === tab)?.label;
  return (
    <Modal open={open} onClose={onClose} title={`ثبت ${label}`}
      footer={<><button className="btn btn-primary" disabled={busy} onClick={submit}>{busy ? <span className="spinner light" /> : <Plus size={15} />} ثبت</button><button className="btn" onClick={onClose}>انصراف</button></>}>
      <div className="grid grid-2" style={{ marginBottom: 12 }}>
        <Field label="تاریخ"><DatePicker className="input" value={f.date} onChange={(e) => set("date", e.target.value)} /></Field>
        <Field label="شاخه"><select className="select" value={f.category} onChange={(e) => set("category", e.target.value)}>
          {(cats || []).map((c: string) => <option key={c} value={c}>{c}</option>)}
        </select></Field>
      </div>
      {tab === "assets" && (
        <div className="grid grid-2" style={{ marginBottom: 12 }}>
          <Field label="نام دارایی"><input className="input" value={f.name} onChange={(e) => set("name", e.target.value)} /></Field>
          <Field label="نوعیت"><select className="select" value={f.type} onChange={(e) => set("type", e.target.value)}>
            <option value="ثابت">ثابت</option><option value="جاری">جاری</option><option value="نامشهود">نامشهود</option>
          </select></Field>
        </div>
      )}
      <div className="grid grid-2" style={{ marginBottom: 12 }}>
        <Field label="ارز"><select className="select" value={f.currency} onChange={(e) => set("currency", e.target.value)}>
          {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
        </select></Field>
        <Field label={tab === "assets" ? "ارزش (به ارز)" : "مبلغ"} req>
          <input className="input ltr" value={tab === "assets" ? f.rate : f.amount} onChange={(e) => set(tab === "assets" ? "rate" : "amount", e.target.value)} />
        </Field>
      </div>
      <Field label="شرح"><textarea className="input" value={f.details} onChange={(e) => set("details", e.target.value)} /></Field>
    </Modal>
  );
}

function CategoryModal({ open, tab, onClose }: any) {
  const TABS = accountTabs();
  const toast = useToast();
  const [name, setName] = useState("");
  const [list, setList] = useState<any[]>([]);
  const table = `${tab}_categories`;
  const load = () => all<any>(`SELECT * FROM ${table} ORDER BY id`).then(setList);
  useEffect(() => { if (open) load(); }, [open, tab]);
  async function add() {
    if (!name.trim()) return;
    await insertRow(table, { uid: uid("CAT"), name: name.trim(), created_at: nowSql(), import_query: "no" });
    setName(""); load(); toast.push("شاخه اضافه شد");
  }
  return (
    <Modal open={open} onClose={onClose} title={`شاخه‌های ${TABS.find((t) => t.id === tab)?.label}`}>
      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="نام شاخه" />
        <button className="btn btn-primary" onClick={add}><Plus size={15} /> افزودن</button>
      </div>
      <div className="table-wrap" style={{ border: "1px solid var(--line)", borderRadius: 10 }}>
        <table className="tbl"><thead><tr><th>#</th><th>نام</th></tr></thead>
          <tbody>{list.map((c) => <tr key={c.id}><td>{c.id}</td><td>{c.name}</td></tr>)}</tbody>
        </table>
      </div>
    </Modal>
  );
}
