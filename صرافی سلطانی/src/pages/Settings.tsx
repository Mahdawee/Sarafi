import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  CheckCircle2, ChevronLeft, Languages, Loader2,
  ReceiptText, Wallet,
} from "lucide-react";
import { useApp } from "../state/app";
import { useAsync } from "../lib/hooks";
import { all, first, getMeta, isTauri, run, setMeta } from "../db/database";
import { CustomerPicker, PageHead, useToast } from "../components/ui";
import { LANGS, translationStats, useI18n } from "../i18n/runtime";

/* ------------------------------------------------------------------ */
/* تنظیمات — صفحهٔ اصلی                                                 */
/* ------------------------------------------------------------------ */
export default function Settings() {
  const { revision } = useApp();
  const [params] = useSearchParams();
  const tab = params.get("tab") || "";
  const toast = useToast();
  const [roznamcha, setRoznamcha] = useState("cash");
  const [savingGeneral, setSavingGeneral] = useState(false);
  const { data, reload } = useAsync(async () => {
    const gs = await first<any>(`SELECT * FROM general_settings ORDER BY id LIMIT 1`);
    if (gs) setRoznamcha(String(gs.records_switch_roznamcha || "cash"));
    const account = await getMeta("expense_account");
    return { gs, account, engine: isTauri() ? "دسکتاپ (SQLite)" : "مرورگر (IndexedDB)" };
  }, [revision]);

  async function saveGeneral() {
    setSavingGeneral(true);
    try {
      const gs = await first<any>(`SELECT id FROM general_settings ORDER BY id LIMIT 1`);
      if (gs) await run(`UPDATE general_settings SET records_switch_roznamcha=? WHERE id=?`, [roznamcha, gs.id]);
      else await run(`INSERT INTO general_settings(uid, branch_id, records_switch_roznamcha, created_at, import_query) VALUES(?,?,?,?,?)`,
        ["", "", roznamcha, new Date().toISOString().slice(0, 19).replace("T", " "), "no"]);
      toast.push("تنظیمات ذخیره شد");
      reload();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
    finally { setSavingGeneral(false); }
  }

  if (tab === "languages") return <LanguagesSettings />;
  if (tab === "expense-account") return <ExpenseAccountSettings />;

  return (
    <>
      <PageHead title="تنظیمات" desc="ظاهر، زبان و ترجیحات برنامه" />

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head">
            <div>
              <h3>نمایش روزنامچه</h3>
              <div className="sub">سندهای پیش‌فرض صفحهٔ روزنامچه</div>
            </div>
          </div>
          <div className="card-body">
            <div className="seg" style={{ width: "fit-content" }}>
              <button className={roznamcha === "cash" ? "active" : ""} onClick={() => setRoznamcha("cash")}>فقط نقد</button>
              <button className={roznamcha === "all" ? "active" : ""} onClick={() => setRoznamcha("all")}>همهٔ اسناد</button>
            </div>
            <p className="muted-note">
              این گزینه تعیین می‌کند روزنامچه در شروع کار چه سندهایی را نشان دهد. از خود صفحهٔ روزنامچه هم قابل تغییر است.
            </p>
            <div className="card-actions">
              <button className="btn btn-primary" disabled={savingGeneral} onClick={saveGeneral}>
                {savingGeneral ? <Loader2 className="spin" size={15} /> : <CheckCircle2 size={15} />} ذخیره
              </button>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <div>
              <h3>زبان و حساب هزینه</h3>
              <div className="sub">ترجیحات پرکاربرد</div>
            </div>
          </div>
          <div className="card-body">
            <Link className="setting-row" to="/settings?tab=languages">
              <span className="setting-row-icon"><Languages size={17} /></span>
              <span className="setting-row-copy"><b>زبان برنامه</b><small>دری، پښتو یا English</small></span>
              <ChevronLeft className="setting-row-chevron" size={17} />
            </Link>
            <Link className="setting-row" to="/settings?tab=expense-account">
              <span className="setting-row-icon"><Wallet size={17} /></span>
              <span className="setting-row-copy"><b>حساب هزینه</b><small>{data?.account ? "انتخاب‌شده" : "انتخاب نشده"}</small></span>
              <ChevronLeft className="setting-row-chevron" size={17} />
            </Link>
            <Link className="setting-row" to="/roznamcha">
              <span className="setting-row-icon"><ReceiptText size={17} /></span>
              <span className="setting-row-copy"><b>روزنامچه</b><small>مشاهدهٔ دفتر روزانه</small></span>
              <ChevronLeft className="setting-row-chevron" size={17} />
            </Link>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-head"><h3>اطلاعات برنامه</h3></div>
        <div className="card-body">
          <div className="kv">
            <dt>برنامه</dt><dd>صرافی سلطانی — نسخهٔ ۱.۰</dd>
            <dt>حالت اجرا</dt><dd>{data?.engine}</dd>
            <dt>ذخیره‌سازی</dt><dd>کاملاً محلی و آفلاین</dd>
          </div>
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* زبان                                                                */
/* ------------------------------------------------------------------ */
function LanguagesSettings() {
  const { lang, setLang } = useI18n();
  const stats = translationStats();
  const pct = (n: number) => Math.round((n / Math.max(1, stats.total)) * 100);
  return (
    <>
      <PageHead title="زبان سیستم" desc="تغییر فوری زبان و جهت صفحه" />
      <div className="lang-cards">
        {LANGS.map((l) => (
          <div className={`lang-card ${l.id === lang ? "active" : ""}`} key={l.id}>
            <div className="lang-card-top">
              <span className="lang-orb">{l.id.toUpperCase()}</span>
              <div>
                <b>{l.native}</b>
                <small>{l.english}</small>
              </div>
              <span className={`chip ${l.id === lang ? "green" : "gray"}`}>{l.dir.toUpperCase()}</span>
            </div>
            <div className="lang-progress"><i style={{ width: `${l.id === "fa" ? 100 : pct(l.id === "en" ? stats.en : stats.ps)}%` }} /></div>
            <div className="lang-card-meta">
              <span>{l.id === "fa" ? "زبان اصلی" : `${pct(l.id === "en" ? stats.en : stats.ps)}٪ ترجمه`}</span>
              {l.id === lang
                ? <span className="chip green">فعال</span>
                : <button className="btn btn-sm btn-primary" onClick={() => setLang(l.id)}>انتخاب</button>}
            </div>
          </div>
        ))}
      </div>
      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-body">
          <p className="muted-note" style={{ margin: 0 }}>
            متن دری مرجع است و هر عبارت به‌صورت خودکار به پشتو و انگلیسی ترجمه می‌شود.
            تغییر زبان فوری است، جهت صفحه (RTL/LTR) خودکار عوض می‌شود و انتخاب شما روی همین دستگاه ذخیره می‌ماند.
          </p>
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* حساب هزینه                                                          */
/* ------------------------------------------------------------------ */
function ExpenseAccountSettings() {
  const toast = useToast();
  const [account, setAccount] = useState("");
  const [saving, setSaving] = useState(false);
  const { data } = useAsync(async () => {
    const [rows, saved] = await Promise.all([
      all<any>(`SELECT uid, TRIM(COALESCE(firstname,'')||' '||COALESCE(lastname,'')) AS name_full, account FROM customers ORDER BY firstname`),
      getMeta("expense_account"),
    ]);
    if (saved) setAccount(saved);
    return rows;
  }, []);
  async function save() {
    setSaving(true);
    try { await setMeta("expense_account", account); toast.push("حساب هزینه ذخیره شد"); }
    catch (e: any) { toast.push(String(e?.message || e), "error"); }
    finally { setSaving(false); }
  }
  return (
    <>
      <PageHead title="حساب هزینه" desc="حسابی که مصارف از آن پرداخت می‌شود" />
      <div className="card">
        <div className="card-body">
          <div className="field" style={{ maxWidth: 420 }}>
            <label>حساب</label>
            <CustomerPicker customers={data || []} value={account} onChange={(v) => setAccount(v)} placeholder="انتخاب حساب…" />
          </div>
          <div className="card-actions">
            <button className="btn btn-primary" disabled={saving} onClick={save}>
              {saving ? <Loader2 className="spin" size={15} /> : null} انتخاب
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
