import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ChevronDown, ChevronUp, CircleDollarSign, Plus, Save } from "lucide-react";
import { useApp } from "../state/app";
import { useAsync } from "../lib/hooks";
import { all, run } from "../db/database";
import { clearCurrencyCache } from "../db/accounting";
import { insertRow, nowSql, uid, updateRow } from "../db/util";
import { Field, Loading, Modal, PageHead, useToast } from "../components/ui";
import { num } from "../lib/format";
import { getPrefs, savePrefs, sortCurrencies } from "../lib/prefs";
import { ColumnHider, ColumnMenu, useColumnVisibility } from "../components/DataTools";

export default function Currencies() {
  const { revision, refresh } = useApp();
  const toast = useToast();
  const [rows, setRows] = useState<any[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [params] = useSearchParams();
  const ratesOnly = params.get("tab") === "rates";
  const tableScope = useRef<HTMLDivElement>(null);
  const cols = useColumnVisibility("currencies");

  const { data, loading, reload } = useAsync(() => all<any>(`SELECT * FROM currencies ORDER BY is_high DESC, id`), [revision]);
  useEffect(() => {
    if (data) setRows(sortCurrencies(data.map((r) => ({ ...r })), getPrefs().currencyOrder));
  }, [data]);

  const set = (i: number, k: string, v: any) => setRows((rs) => rs.map((r, idx) => idx === i ? { ...r, [k]: v } : r));
  function move(i: number, delta: number) {
    const j = i + delta;
    if (j < 0 || j >= rows.length) return;
    setRows((rs) => {
      const next = [...rs];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }

  async function saveAll() {
    setBusy(true);
    try {
      for (const r of rows) {
        await updateRow("currencies", r.id, {
          name: r.name, symbol: r.symbol, is_high: r.is_high, is_hide: r.is_hide,
          is_afghani: r.is_afghani, usd_rate: String(r.usd_rate), db_rate: String(r.db_rate),
          balancesheet_rate: String(r.balancesheet_rate), max_limit: r.max_limit == null ? null : String(r.max_limit),
        });
      }
      savePrefs({ currencyOrder: rows.map((r) => String(r.uid)) });
      clearCurrencyCache(); refresh();
      toast.push("نرخ‌ها و ترتیب اسعار ذخیره شدند"); reload();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); } finally { setBusy(false); }
  }

  if (ratesOnly) {
    return (
      <>
        <PageHead title="تعین نرخ گل صبح" desc="نرخ هر واحد پول در برابر دالر"
          actions={<button className="btn btn-primary" disabled={busy} onClick={saveAll}>{busy ? <span className="spinner light" /> : <Save size={15} />} ثبت</button>} />
        <div className="card">
          <div className="card-body">
            <div className="entry-grid entry-grid-4">
              {rows.map((r: any) => {
                const idx = rows.findIndex((x) => x.uid === r.uid);
                return (
                  <div className="field" key={r.uid}>
                    <label>{r.name}-Equalance Rate</label>
                    <input className="input ltr" value={r.usd_rate || ""} onChange={(e) => set(idx, "usd_rate", e.target.value)} />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <PageHead title="اسعار و نرخ‌ها" desc="نرخ هر ارز در برابر دالر و نرخ‌های ترازنامه"
        actions={<><ColumnMenu labels={["ترتیب", "نام ارز", "علامت", "حداکثر حد", "بالاتر از دالر", "افغانی", "نرخ دالر", "نرخ دفتر", "نرخ ترازنامه", "نمایش در روزنامچه", "ثبت‌کننده"]}
          hidden={cols.hidden} onToggle={cols.toggle} onReset={cols.reset}
          widths={cols.widths} onWidth={cols.setWidth} onResetWidths={cols.resetWidths} /><button className="btn" onClick={() => setOpen(true)}><Plus size={15} /> ارز جدید</button><button className="btn btn-primary" disabled={busy} onClick={saveAll}>{busy ? <span className="spinner light" /> : <Save size={15} />} ذخیرهٔ نرخ‌ها</button></>} />

      <div className="notice info" style={{ marginBottom: 14 }}>
        <div>
          قرارداد نرخ: ارزهای «بالاتر از دالر» (مثل یورو) — نرخ = ارزش یک واحد به دالر و در محاسبه ضرب می‌شود.
          ارزهای پایین‌تر (افغانی، کلدار) — نرخ = تعداد واحد در یک دالر و تقسیم می‌شود.
          نرخ ترازنامه برای محاسبهٔ ارزش دفتری استفاده می‌گردد.
          <b style={{ display: "block", marginTop: 4 }}>با فلش‌های «ترتیب» جای ارزها را عوض کنید؛ همان ترتیب در همهٔ فرم‌ها، فیلترها و گزارش‌ها اعمال می‌شود.</b>
          <b style={{ display: "block", marginTop: 4 }}>ستون «نمایش در روزنامچه» تعیین می‌کند کدام ارزها در ستون‌های آمد/رفت روزنامچه دیده شوند؛ ارزهای پنهان از آن جدول حذف می‌شوند.</b>
        </div>
      </div>

      <div className="card">
        {loading ? <Loading /> : (
          <div className="table-wrap" ref={tableScope}>
            <ColumnHider scopeRef={tableScope} hidden={cols.hidden} widths={cols.widths} />
            <table className="tbl">
              <thead>
                <tr>
                  <th style={{ width: 86 }}>ترتیب</th><th>نام ارز</th><th>علامت</th><th className="ltr">حداکثر حد</th><th>بالاتر از دالر</th><th>افغانی</th>
                  <th className="ltr">نرخ دالر</th><th className="ltr">نرخ دفتر</th><th className="ltr">نرخ ترازنامه</th><th>نمایش در روزنامچه</th><th>ثبت‌کننده</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.uid}>
                    <td>
                      <div className="tbl-act" style={{ justifyContent: "center" }}>
                        <button type="button" className="act" title="بالا" disabled={i === 0} onClick={() => move(i, -1)}><ChevronUp /></button>
                        <span style={{ fontSize: 10.5, color: "var(--muted)", minWidth: 14 }}>{i + 1}</span>
                        <button type="button" className="act" title="پایین" disabled={i === rows.length - 1} onClick={() => move(i, 1)}><ChevronDown /></button>
                      </div>
                    </td>
                    <td><b>{r.name}</b></td>
                    <td><input className="input ltr" style={{ width: 80, height: 30 }} value={r.symbol || ""} onChange={(e) => set(i, "symbol", e.target.value)} /></td>
                    <td><input className="input ltr" style={{ width: 90, height: 30 }} value={r.max_limit || ""} onChange={(e) => set(i, "max_limit", e.target.value)} /></td>
                    <td>
                      <select className="select" style={{ width: 80, height: 30 }} value={r.is_high === "yes" ? "yes" : "no"} onChange={(e) => set(i, "is_high", e.target.value)}>
                        <option value="no">خیر</option><option value="yes">بلی</option>
                      </select>
                    </td>
                    <td><span className={`chip ${r.is_afghani === "yes" ? "gold" : "gray"}`}>{r.is_afghani === "yes" ? "بلی" : "خیر"}</span></td>
                    <td><input className="input ltr" style={{ width: 100, height: 30 }} value={r.usd_rate || ""} onChange={(e) => set(i, "usd_rate", e.target.value)} /></td>
                    <td><input className="input ltr" style={{ width: 100, height: 30 }} value={r.db_rate || ""} onChange={(e) => set(i, "db_rate", e.target.value)} /></td>
                    <td><input className="input ltr" style={{ width: 100, height: 30 }} value={r.balancesheet_rate || ""} onChange={(e) => set(i, "balancesheet_rate", e.target.value)} /></td>
                    <td>
                      <select className="select" style={{ width: 112, height: 30 }} title="نمایش این ارز در ستون‌های روزنامچه" value={r.is_hide === "yes" ? "yes" : "no"} onChange={(e) => set(i, "is_hide", e.target.value)}>
                        <option value="no">نمایش</option><option value="yes">پنهان</option>
                      </select>
                    </td>
                    <td style={{ fontSize: 10.5, color: "var(--muted)" }}>{r.user_name || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <AddCurrency open={open} onClose={() => setOpen(false)} onSaved={() => { reload(); refresh(); }} />
    </>
  );
}

function AddCurrency({ open, onClose, onSaved }: any) {
  const toast = useToast();
  const [f, setF] = useState<any>({ name: "", symbol: "", rate: "", high: "no", afghani: "no", limit: "", roznamcha: "show" });
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  useEffect(() => { if (open) setF({ name: "", symbol: "", rate: "", high: "no", afghani: "no", limit: "", roznamcha: "show" }); }, [open]);

  async function submit() {
    if (!f.name.trim()) { toast.push("نام ارز را وارد کنید", "error"); return; }
    await insertRow("currencies", {
      uid: uid("CRC"), name: f.name.trim(), symbol: f.symbol || f.name, built_in: "no",
      is_hide: f.roznamcha === "hide" ? "yes" : "no", is_high: f.high, is_afghani: f.afghani,
      usd_rate: String(num(f.rate) || 1), db_rate: "1", balancesheet_rate: String(num(f.rate) || 1),
      micro_accounts_rate: String(num(f.rate) || 1), micro_cash_rate: String(num(f.rate) || 1),
      ist_rate: String(num(f.rate) || 1),
      micro_accounts_formula: f.high === "yes" ? "multiply" : "divide",
      micro_cash_formula: f.high === "yes" ? "multiply" : "divide",
      balancesheet_formula: f.high === "yes" ? "multiply" : "divide",
      ist_formula: f.high === "yes" ? "multiply" : "divide",
      max_limit: f.limit === "" ? 0 : Number(f.limit), created_at: nowSql(), import_query: "no",
    });
    clearCurrencyCache();
    toast.push("ارز اضافه شد"); onSaved(); onClose();
  }

  return (
    <Modal open={open} onClose={onClose} title="افزودن ارز جدید"
      footer={<><button className="btn btn-primary" onClick={submit}><Plus size={15} /> افزودن</button><button className="btn" onClick={onClose}>انصراف</button></>}>
      <div className="grid grid-2" style={{ marginBottom: 12 }}>
        <Field label="نام ارز" req><input className="input" value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="مثلاً لیر ترکیه" /></Field>
        <Field label="علامت"><input className="input" value={f.symbol} onChange={(e) => set("symbol", e.target.value)} /></Field>
      </div>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <Field label="نرخ به دالر"><input className="input ltr" value={f.rate} onChange={(e) => set("rate", e.target.value)} /></Field>
        <Field label="بالاتر از دالر"><select className="select" value={f.high} onChange={(e) => set("high", e.target.value)}><option value="no">خیر</option><option value="yes">بلی</option></select></Field>
        <Field label="افغانی"><select className="select" value={f.afghani} onChange={(e) => set("afghani", e.target.value)}><option value="no">خیر</option><option value="yes">بلی</option></select></Field>
      </div>
      <div className="grid grid-2">
        <Field label="حداکثر حد"><input className="input ltr" value={f.limit} onChange={(e) => set("limit", e.target.value)} /></Field>
        <Field label="نمایش در روزنامچه">
          <select className="select" value={f.roznamcha} onChange={(e) => set("roznamcha", e.target.value)}>
            <option value="show">نمایش</option><option value="hide">پنهان</option>
          </select>
        </Field>
      </div>
    </Modal>
  );
}
