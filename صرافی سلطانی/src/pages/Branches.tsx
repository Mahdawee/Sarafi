import { useEffect, useRef, useState } from "react";
import { Building2, Pencil, Plus } from "lucide-react";
import { useApp } from "../state/app";
import { useAsync } from "../lib/hooks";
import { all, run } from "../db/database";
import { insertRow, nowSql, uid, updateRow } from "../db/util";
import { DateText, Empty, Field, Modal, PageHead, useToast } from "../components/ui";
import { fmt } from "../lib/format";
import { ColumnHider, ColumnMenu, useColumnVisibility } from "../components/DataTools";

export default function Branches() {
  const { revision, refresh } = useApp();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const tableScope = useRef<HTMLDivElement>(null);
  const cols = useColumnVisibility("branches");
  const { data, reload } = useAsync(() => all<any>(`SELECT * FROM branches ORDER BY central DESC, id`), [revision]);

  const [f, setF] = useState<any>({ name: "", address: "", banner: "", phone_1: "", phone_2: "", phone_3: "", central: "no" });
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));

  useEffect(() => {
    if (!open) return;
    if (editing) setF({ ...editing });
    else setF({ name: "", address: "", banner: "", phone_1: "", phone_2: "", phone_3: "", central: "no" });
  }, [open, editing]);

  async function submit() {
    if (!f.name?.trim()) { toast.push("نام شعبه ضروری است", "error"); return; }
    try {
      if (editing) {
        await updateRow("branches", editing.id, { name: f.name, address: f.address, banner: f.banner, phone_1: f.phone_1, phone_2: f.phone_2, phone_3: f.phone_3, central: f.central });
      } else {
        if (f.central === "yes") await run(`UPDATE branches SET central='no'`);
        await insertRow("branches", {
          uid: uid("BCH"), name: f.name, address: f.address, banner: f.banner,
          phone_1: f.phone_1, phone_2: f.phone_2, phone_3: f.phone_3,
          central: f.central, created_at: nowSql(), import_query: "no",
        });
      }
      toast.push("شعبه ذخیره شد"); setOpen(false); setEditing(null); reload(); refresh();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  return (
    <>
      <PageHead title="شعبات" desc="مدیریت شعبات و حساب‌های شرکت"
        actions={<><ColumnMenu labels={["شماره", "نام شعبه", "حساب شرکت", "آدرس", "تلیفون", "ثبت‌کننده", "عملیات"]}
          hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset}
          widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} /><button className="btn btn-primary" onClick={() => { setEditing(null); setOpen(true); }}><Plus size={16} /> شعبهٔ جدید</button></>} />
      <div className="card">
        <div className="table-wrap" ref={tableScope}>
          <ColumnHider scopeRef={tableScope} hidden={cols.hidden} widths={cols.widths} />
          {(data || []).length ? (
            <table className="tbl">
              <thead><tr><th style={{ width: 55 }}>شماره</th><th>نام شعبه</th><th>حساب شرکت</th><th>آدرس</th><th>تلیفون</th><th>ثبت‌کننده</th><th style={{ width: 58 }}>عملیات</th></tr></thead>
              <tbody>
                {(data || []).map((b: any, i: number) => (
                  <tr key={b.uid}>
                    <td>{i + 1}</td>
                    <td style={{ fontWeight: 700 }}>{b.name} {b.central === "yes" && <span className="chip green">مرکزی</span>}</td>
                    <td><span className="chip gray" dir="ltr">{b.company_account || "—"}</span></td>
                    <td style={{ maxWidth: 280, fontSize: 10.5, color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={b.address || ""}>{b.address || "—"}</td>
                    <td dir="ltr" style={{ textAlign: "right", fontSize: 10.5 }}>{b.phone_1 || "—"}</td>
                    <td style={{ fontSize: 10.5, color: "var(--muted)" }}>{b.user_name || "—"}</td>
                    <td><button className="act" title="ویرایش" onClick={() => { setEditing(b); setOpen(true); }}><Pencil /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <Empty title="شعبه‌ای ایجاد نشده" />}
        </div>
      </div>

      <Modal open={open} onClose={() => { setOpen(false); setEditing(null); }} title={editing ? "ویرایش شعبه" : "شعبهٔ جدید"}
        footer={<><button className="btn btn-primary" onClick={submit}>{editing ? "ذخیره" : "ایجاد شعبه"}</button><button className="btn" onClick={() => { setOpen(false); setEditing(null); }}>انصراف</button></>}>
        <Field label="نام شعبه" req style={{ marginBottom: 12 }}><input className="input" value={f.name || ""} onChange={(e) => set("name", e.target.value)} /></Field>
        <Field label="آدرس" style={{ marginBottom: 12 }}><textarea className="input" value={f.address || ""} onChange={(e) => set("address", e.target.value)} /></Field>
        <Field label="بنر" style={{ marginBottom: 12 }}>
          <label className="ms-file">
            <span>{f.banner || "فایلی انتخاب نشده"}</span>
            <input type="file" onChange={(e) => set("banner", e.target.files?.[0]?.name || "")} />
          </label>
        </Field>
        <div className="grid grid-3" style={{ marginBottom: 12 }}>
          <Field label="تلیفون ۱"><input className="input ltr" value={f.phone_1 || ""} onChange={(e) => set("phone_1", e.target.value)} /></Field>
          <Field label="تلیفون ۲"><input className="input ltr" value={f.phone_2 || ""} onChange={(e) => set("phone_2", e.target.value)} /></Field>
          <Field label="تلیفون ۳"><input className="input ltr" value={f.phone_3 || ""} onChange={(e) => set("phone_3", e.target.value)} /></Field>
        </div>
        <label className="radio"><input type="checkbox" checked={f.central === "yes"} onChange={(e) => set("central", e.target.checked ? "yes" : "no")} /><span /> مرکزی</label>
      </Modal>
    </>
  );
}
