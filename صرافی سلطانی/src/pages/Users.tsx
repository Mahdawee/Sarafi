import { useRef, useState } from "react";
import { KeyRound, Plus, ShieldCheck, Trash2, UserCog, UserX } from "lucide-react";
import { useApp } from "../state/app";
import { useAsync } from "../lib/hooks";
import { all, run } from "../db/database";
import { adminSetPassword, createUserWithRecovery } from "../db/auth";
import { updateRow } from "../db/util";
import { DateText, Empty, Field, Modal, PageHead, useToast, UserCell } from "../components/ui";
import { getSession } from "../state/session";
import { isAdmin } from "../state/session";
import { LANGS } from "../i18n/runtime";
import { ColumnHider, ColumnMenu, useColumnVisibility } from "../components/DataTools";

export default function Users() {
  const { revision, refresh } = useApp();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ name: "", username: "", password: "", role: "viewer", branch_id: "", language: "fa", list_type: "black_list", status: "active" });
  const [resetU, setResetU] = useState<any>(null);
  const [np, setNp] = useState("");
  const [rotate, setRotate] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [lastKey, setLastKey] = useState<string | null>(null);
  const sess = getSession();
  const tableScope = useRef<HTMLDivElement>(null);
  const cols = useColumnVisibility("users");
  const { data, reload } = useAsync(async () => {
    const [rows, branches, logins] = await Promise.all([
      all<any>(`SELECT u.*, (SELECT name FROM branches b WHERE b.uid = u.branch_id) AS branch_name FROM users u ORDER BY u.id`),
      all<any>(`SELECT uid, name FROM branches ORDER BY name`),
      all<any>(`SELECT k, v FROM _soltani_meta WHERE k LIKE 'last_login:%'`).catch(() => [] as any[]),
    ]);
    // آخرین ورود از متای برنامه خوانده می‌شود (ثبت در auth.ts).
    const lastLogin = new Map<string, string>(logins.map((r: any) => [String(r.k).slice("last_login:".length), String(r.v)]));
    return { rows: rows.map((u: any) => ({ ...u, last_login_at: lastLogin.get(String(u.id)) ?? null })), branches };
  }, [revision]);
  const rows = data?.rows || [];

  if (!isAdmin()) {
    return <><PageHead title="کاربران" desc="دسترسی محدود" /><div className="card"><Empty title="دسترسی ندارید" desc="فقط مدیر سیستم می‌تواند کاربران را مدیریت کند" /></div></>;
  }

  async function add() {
    setBusy(true);
    try {
      const created = await createUserWithRecovery({
        name: f.name, username: f.username, password: f.password, role: f.role,
        branchId: f.branch_id || sess?.branch_id, language: f.language,
        listType: f.list_type, status: f.status,
      });
      setLastKey(created.recoveryKey);
      toast.push("کاربر ساخته شد — کلید بازیابی را به او بدهید"); setOpen(false);
      setF({ name: "", username: "", password: "", role: "viewer", branch_id: "", language: "fa", list_type: "black_list", status: "active" });
      reload(); refresh();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setBusy(false); }
  }
  async function toggle(u: any) {
    await updateRow("users", u.id, { status: u.status === "active" ? "inactive" : "active" });
    reload(); refresh(); toast.push("وضعیت کاربر تغییر کرد");
  }
  async function doReset() {
    if (!resetU) return;
    if (np.length < 6) { toast.push("رمز عبور باید حداقل ۶ حرف باشد", "error"); return; }
    setResetBusy(true);
    try {
      const r = await adminSetPassword(resetU.id, np, rotate);
      if (r.recoveryKey) setLastKey(r.recoveryKey);
      toast.push(rotate ? "رمز عبور بازنشانی شد — کلید بازیابی تازه را بدهید" : "رمز عبور بازنشانی شد");
      setResetU(null); setNp(""); setRotate(false);
      reload(); refresh();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setResetBusy(false); }
  }

  async function remove(u: any) {
    if (u.username === sess?.username) { toast.push("حساب خودتان را حذف نمی‌توانید", "error"); return; }
    if (u.role === "admin" && rows.filter((x) => x.role === "admin" && x.status === "active").length <= 1) {
      toast.push("آخرین مدیر سیستم قابل حذف نیست", "error"); return;
    }
    await run(`DELETE FROM users WHERE id=?`, [u.id]); reload(); refresh(); toast.push("کاربر حذف شد");
  }

  return (
    <>
      {lastKey && (
        <div className="notice warn" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div>کلید بازیابی جدید: <b dir="ltr" style={{ letterSpacing: 1 }}>{lastKey}</b> — فقط یک بار نمایش داده می‌شود؛ آن را به کاربر بدهید.</div>
          <button className="btn btn-sm" onClick={() => { navigator.clipboard?.writeText(lastKey); toast.push("کلید کپی شد"); }}>کپی</button>
          <button className="btn btn-sm" onClick={() => setLastKey(null)}>بستن</button>
        </div>
      )}
      <PageHead title="کاربران و دسترسی‌ها" desc="مدیریت کاربران سیستم"
        actions={<><ColumnMenu labels={["شماره", "نام", "نام کاربری", "وضعیت", "شعبه", "نقش", "آخرین ورود", "عملیات"]}
          hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset}
          widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} /><button className="btn btn-primary" onClick={() => setOpen(true)}><Plus size={16} /> کاربر جدید</button></>} />
      <div className="card">
        <div className="table-wrap" ref={tableScope}>
          <ColumnHider scopeRef={tableScope} hidden={cols.hidden} widths={cols.widths} />
          {rows.length ? (
            <table className="tbl">
              <thead><tr><th style={{ width: 55 }}>شماره</th><th>نام</th><th>نام کاربری</th><th>وضعیت</th><th>شعبه</th><th>نقش</th><th>آخرین ورود</th><th style={{ width: 86 }}>عملیات</th></tr></thead>
              <tbody>
                {rows.map((u, i) => (
                  <tr key={u.id}>
                    <td>{i + 1}</td>
                    <td><UserCell name={u.name} sub={u.user_name || undefined} /></td>
                    <td dir="ltr" style={{ fontSize: 11.5 }}>{u.username}</td>
                    <td>{u.status === "active" ? <span className="chip green"><ShieldCheck size={11} /> فعال</span> : <span className="chip red">غیرفعال</span>}</td>
                    <td style={{ fontSize: 10.5, color: "var(--muted)" }}>{u.branch_name || u.branch_id || "—"}</td>
                    <td>
                      <span className={`chip ${u.role === "admin" ? "violet" : u.role === "viewer" ? "gray" : "blue"}`}>
                        {u.role === "viewer" ? "ناظر" : "مدیر"}
                      </span>
                    </td>
                    <td><DateText value={u.last_login_at} withTime /></td>
                    <td>
                      <div className="tbl-act">
                        <button className="act" title="بازنشانی رمز عبور" onClick={() => { setResetU(u); setNp(""); setRotate(false); }}><KeyRound /></button>
                        <button className="act" title="تغییر وضعیت" onClick={() => toggle(u)}><UserX /></button>
                        <button className="act danger" title="حذف" onClick={() => remove(u)}><Trash2 /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <Empty title="کاربری وجود ندارد" />}
        </div>
      </div>

      <Modal open={open} onClose={() => setOpen(false)} title="کاربر جدید"
        footer={<><button className="btn btn-primary" disabled={busy} onClick={add}>{busy ? <span className="spinner light" /> : <UserCog size={15} />} ساخت کاربر</button><button className="btn" onClick={() => setOpen(false)}>انصراف</button></>}>
        <div className="grid grid-2" style={{ marginBottom: 12 }}>
          <Field label="نام کامل" req><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="نام کاربری" req><input className="input ltr" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} /></Field>
        </div>
        <div className="grid grid-2" style={{ marginBottom: 12 }}>
          <Field label="رمز عبور" req><input className="input ltr" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
          <Field label="زبان"><select className="select" value={f.language} onChange={(e) => setF({ ...f, language: e.target.value })}>
            {LANGS.map((l) => <option key={l.id} value={l.id}>{l.native}{l.id === "en" ? "" : ` — ${l.english}`}</option>)}
          </select></Field>
        </div>
        <div className="grid grid-2" style={{ marginBottom: 12 }}>
          <Field label="نقش"><select className="select" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
            <option value="admin">مدیر — دسترسی کامل</option>
            <option value="viewer">ناظر — فقط مشاهده</option>
          </select></Field>
          <Field label="نوع کاربر"><select className="select" value={f.list_type} onChange={(e) => setF({ ...f, list_type: e.target.value })}>
            <option value="black_list">لیست سیاه / همه</option>
            <option value="white_list">لیست سفید</option>
          </select></Field>
        </div>
        <div className="grid grid-2" style={{ marginBottom: 12 }}>
          <Field label="شعبه"><select className="select" value={f.branch_id} onChange={(e) => setF({ ...f, branch_id: e.target.value })}>
            <option value="">شعبه را انتخاب کنید</option>
            {data?.branches.map((b: any) => <option key={b.uid} value={b.uid}>{b.name}</option>)}
          </select></Field>
          <Field label="وضعیت">
            <div className="radio-row">
              <label className="radio"><input type="radio" name="u-status" checked={f.status === "active"} onChange={() => setF({ ...f, status: "active" })} /><span /> فعال</label>
              <label className="radio"><input type="radio" name="u-status" checked={f.status !== "active"} onChange={() => setF({ ...f, status: "inactive" })} /><span /> غیرفعال</label>
            </div>
          </Field>
        </div>
        <div className="notice info" style={{ marginTop: 12 }}><div>رمز عبور باید حداقل ۶ حرف باشد. نقش «ناظر» فقط اجازهٔ مشاهده دارد.</div></div>
      </Modal>

      <Modal open={!!resetU} onClose={() => setResetU(null)} title={resetU ? `بازنشانی رمز عبور «${resetU.name}»` : ""}
        footer={<>
          <button className="btn btn-primary" disabled={resetBusy} onClick={() => void doReset()}>
            {resetBusy ? <span className="spinner light" /> : <KeyRound size={15} />} بازنشانی رمز
          </button>
          <button className="btn" onClick={() => setResetU(null)}>انصراف</button>
        </>}>
        <div className="grid grid-2" style={{ marginBottom: 8 }}>
          <div className="field"><label>رمز عبور جدید</label>
            <input className="input ltr" type="password" value={np} onChange={(e) => setNp(e.target.value)} autoComplete="new-password" />
          </div>
          <div className="field"><label>گزینه‌ها</label>
            <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, marginTop: 8 }}>
              <input type="checkbox" checked={rotate} onChange={(e) => setRotate(e.target.checked)} />
              کلید بازیابی تازه بساز (کلید قبلی باطل می‌شود)
            </label>
          </div>
        </div>
        <div className="muted-note">رمز جدید بلافاصله اعمال می‌شود؛ کاربر با همان نام کاربری قبلی و رمز تازه وارد می‌شود.</div>
      </Modal>
    </>
  );
}
