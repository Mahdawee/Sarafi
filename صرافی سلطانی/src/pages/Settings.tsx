import { useEffect, useRef, useState } from "react";
import { todaySql } from "../db/util";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  AlertTriangle, Check, CheckCheck, CheckCircle2, Contrast, Database, Eye, FileJson,
  HardDriveDownload, Info, KeyRound, Loader2, LogOut, Moon, Palette, RefreshCw,
  RotateCcw, SlidersHorizontal, Sparkles, Sun, Upload, UserCog, UserPlus, Users, Wallet,
} from "lucide-react";
import { useApp } from "../state/app";
import { useBackgroundTasks } from "../state/tasks";
import { useAsync } from "../lib/hooks";
import {
  databaseSize, first, getMeta, initDatabase, isTauri, resetDatabase, scalar, setMeta,
} from "../db/database";
import { importSqlFile, type ImportProgress, type ImportResult } from "../db/sql-import";
import { databaseStats, exportJsonBackup, exportSqlBackup } from "../db/export";
import { changePassword, changeUsername, createUserWithRecovery, ensureDefaultAdmin, logout } from "../db/auth";
import { approvePendingTransactions } from "../db/accounting";
import { Confirm, CustomerPicker, DatePicker, Field, Logo, Notice, PageHead, SearchSelect, useToast } from "../components/ui";
import { fmt } from "../lib/format";
import { clearSession, isAdmin, setSession } from "../state/session";
import { TABLES } from "../db/schema.generated";
import { LANGS, t, translationStats, useI18n } from "../i18n/runtime";
import { applyPrefs, DEFAULT_PREFS, getPrefs, savePrefs, type Accent, type Density, type Prefs } from "../lib/prefs";
import { THEME_META, type ThemeId } from "../lib/themes";
import { nowClock, TIMEZONE_IDS, todayIso, todayJalali } from "../lib/jalali";
import { getLetterhead, resetLetterhead, saveLetterhead } from "../lib/letterhead";
import { clearPageMemory, clearScrollMemory } from "../lib/pageMemory";
import { LetterheadBlock } from "../components/Letterhead";
import { LicenseInfoCard } from "../components/LicenseGate";
import { ownerStoredPayload } from "../license/license";
import { SupervisorTab } from "../components/SupervisorSettings";
import { FullBackupSettings } from "../components/FullBackupSettings";

type TabId = "general" | "appearance" | "accounting" | "account" | "backup" | "supervisor" | "system";

const THEME_ICON: Record<ThemeId, any> = {
  light: Sun,
  dark: Moon,
  contrast: Contrast,
  aurora: Sparkles,
};

const TZ_LABELS: Record<string, string> = {
  "Asia/Kabul": "کابل — افغانستان (AFT)",
  "Asia/Tehran": "تهران — ایران",
  "Asia/Dubai": "دوبی — امارات",
  "Asia/Karachi": "کراچی — پاکستان",
  "Asia/Tashkent": "تاشکند — ازبکستان",
  "Asia/Riyadh": "ریاض — عربستان",
  "Asia/Istanbul": "استانبول — ترکیه",
  "UTC": "UTC — زمان جهانی",
  "Europe/London": "لندن — بریتانیا",
  "America/New_York": "نیویورک — آمریکا",
};

const ACCENTS: Array<{ id: Accent; label: string; color: string }> = [
  { id: "indigo", label: "نیلی", color: "#4f46e5" },
  { id: "emerald", label: "زمردی", color: "#0f9d76" },
  { id: "blue", label: "آبی", color: "#2563eb" },
  { id: "rose", label: "گلی", color: "#e11d48" },
  { id: "amber", label: "کهربایی", color: "#b45309" },
];

function tabs(): Array<{ id: TabId; label: string; icon: any }> {
  return [
    { id: "general", label: "عمومی", icon: SlidersHorizontal },
    { id: "appearance", label: "ظاهر", icon: Palette },
    { id: "accounting", label: "حسابداری", icon: Wallet },
    { id: "account", label: "حساب و کاربران", icon: UserCog },
    { id: "backup", label: "داده و پشتیبان", icon: Database },
    ...(isTauri() ? [{ id: "supervisor" as TabId, label: "سایت ناظران", icon: Eye }] : []),
    { id: "system", label: "سیستم", icon: Info },
  ];
}

export default function Settings() {
  const [params, setParams] = useSearchParams();
  const raw = params.get("tab") || "general";
  const tab: TabId = (["general", "appearance", "accounting", "account", "backup", "supervisor", "system"] as string[]).includes(raw)
    ? (raw as TabId)
    : raw === "languages" ? "general" : raw === "expense-account" ? "accounting" : "general";

  return (
    <>
      <PageHead title="تنظیمات" desc="برنامه را مطابق کار روزانهٔ خود تنظیم کنید" />
      <div className="tabs settings-tabs">
        {tabs().map((t) => (
          <button key={t.id} className={tab === t.id ? "active" : ""} onClick={() => setParams({ tab: t.id }, { replace: true })}>
            <t.icon size={14} /> {t.label}
          </button>
        ))}
      </div>
      <div className="settings-page">
        {tab === "general" && <GeneralTab />}
        {tab === "appearance" && <AppearanceTab />}
        {tab === "accounting" && <AccountingTab />}
        {tab === "account" && <AccountTab />}
        {tab === "backup" && <BackupTab />}
        {tab === "supervisor" && isTauri() && <SupervisorTab />}
        {tab === "system" && <SystemTab />}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* عمومی                                                               */
/* ------------------------------------------------------------------ */
function GeneralTab() {
  const { lang, setLang, t } = useI18n();
  const [prefs, setPrefs] = useState<Prefs>(getPrefs());
  const [sampleDate, setSampleDate] = useState(todayIso());
  const [lh, setLh] = useState(getLetterhead());
  const stats = translationStats();
  const pct = (n: number) => Math.round((n / Math.max(1, stats.total)) * 100);

  function update(patch: Partial<Prefs>) { setPrefs(savePrefs(patch)); }
  function patchLh(patch: Partial<typeof lh>) { setLh(saveLetterhead(patch)); }
  function pickLogo(file?: File | null) {
    if (!file) return;
    if (file.size > 400 * 1024) { alert("حجم لوگو باید کمتر از ۴۰۰ کیلوبایت باشد"); return; }
    const reader = new FileReader();
    reader.onload = () => patchLh({ logo: String(reader.result || "") });
    reader.readAsDataURL(file);
  }

  return (
    <div className="grid grid-2">
      <div className="card">
        <div className="card-head"><div><h3>زبان برنامه</h3><div className="sub">تغییر فوری، بدون راه‌اندازی مجدد</div></div></div>
        <div className="card-body">
          <div className="lang-cards compact">
            {LANGS.map((l) => (
              <div className={`lang-card ${l.id === lang ? "active" : ""}`} key={l.id}>
                <div className="lang-card-top">
                  <span className="lang-orb">{l.id.toUpperCase()}</span>
                  <div><b>{l.native}</b><small>{l.english}</small></div>
                </div>
                <div className="lang-progress"><i style={{ width: `${l.id === "fa" ? 100 : pct(l.id === "en" ? stats.en : stats.ps)}%` }} /></div>
                <div className="lang-card-meta">
                  <span>{l.id === "fa" ? "زبان مرجع" : `${pct(l.id === "en" ? stats.en : stats.ps)}٪ ترجمه`}</span>
                  {l.id === lang ? <span className="chip green">فعال</span>
                    : <button className="btn btn-sm btn-primary" onClick={() => setLang(l.id)}>انتخاب</button>}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><div><h3>قالب اعداد</h3><div className="sub">روش نمایش مبلغ‌ها در کل برنامه</div></div></div>
        <div className="card-body">
          <div className="seg" style={{ width: "fit-content" }}>
            <button className={prefs.digits === "latin" ? "active" : ""} onClick={() => update({ digits: "latin" })}>۱۲۳ لاتین</button>
            <button className={prefs.digits === "persian" ? "active" : ""} onClick={() => update({ digits: "persian" })}>۱۲۳ دری</button>
          </div>
          <p className="muted-note">مبلغ‌ها، شماره حواله و تاریخ‌ها با همین قالب نمایش داده می‌شوند. ورودی‌ها در هر حالت با اعداد لاتین هم پذیرفته می‌شوند.</p>
          <div className="stat" style={{ marginTop: 16, boxShadow: "none" }}>
            <div className="label">نمونهٔ نمایش</div>
            <div className="value" dir={prefs.digits === "persian" ? "rtl" : "ltr"}>{fmt(1245600)}</div>
            <div className="foot">مبلغ نمونه به ارز اصلی</div>
          </div>
        </div>
      </div>

      <div className="card" style={{ gridColumn: "1 / -1" }}>
        <div className="card-head"><div><h3>تاریخ و ساعت</h3><div className="sub">در همهٔ صفحات، فرم‌ها و تاریخ‌گزین‌ها اعمال می‌شود</div></div></div>
        <div className="card-body">
          <div className="grid grid-2">
            <div>
              <div className="section-title" style={{ marginTop: 0 }}>نوعیت تقویم</div>
              <div className="seg" style={{ width: "fit-content", flexWrap: "wrap" }}>
                <button className={prefs.calendar === "jalali" ? "active" : ""} onClick={() => update({ calendar: "jalali" })}>هجری شمسی</button>
                <button className={prefs.calendar === "gregorian" ? "active" : ""} onClick={() => update({ calendar: "gregorian" })}>میلادی</button>
                <button className={prefs.calendar === "hijri" ? "active" : ""} onClick={() => update({ calendar: "hijri" })}>هجری قمری</button>
              </div>
            </div>
            <div>
              <div className="section-title" style={{ marginTop: 0 }}>نوعیت ساعت</div>
              <div className="seg" style={{ width: "fit-content" }}>
                <button className={prefs.clock === "24" ? "active" : ""} onClick={() => update({ clock: "24" })}>۲۴ ساعته</button>
                <button className={prefs.clock === "12" ? "active" : ""} onClick={() => update({ clock: "12" })}>۱۲ ساعته</button>
              </div>
            </div>
            <div style={{ gridColumn: "1 / -1" }}>
              <div className="section-title" style={{ marginTop: 0 }}>منطقهٔ زمانی</div>
              <SearchSelect value={prefs.timezone} onChange={(v) => update({ timezone: v })}
                options={TIMEZONE_IDS.map((z) => ({ value: z, label: TZ_LABELS[z] || z }))} />
            </div>
          </div>
          <div className="date-time-preview">
            <div><small>تاریخ امروز</small><b>{todayJalali()}</b></div>
            <div><small>ساعت فعلی</small><b dir="ltr">{nowClock()}</b></div>
            <div className="date-preview-picker"><small>نمونهٔ تاریخ‌گزین</small><DatePicker value={sampleDate} onChange={(e) => setSampleDate(e.target.value)} style={{ width: 190 }} /></div>
          </div>
        </div>
      </div>

      <div className="card" style={{ gridColumn: "1 / -1" }}>
        <div className="card-head"><div><h3>روزنامچه — همه یا فقط نقد</h3><div className="sub">پیش‌فرض دفتر معاملات؛ در خود روزنامچه هم قابل تغییر است</div></div></div>
        <div className="card-body">
          <div className="grid grid-3" style={{ alignItems: "end" }}>
            <div className="field"><label>نمایش پیش‌فرض</label>
              <select className="select" value={prefs.roznamchaFilter} onChange={(e) => update({ roznamchaFilter: e.target.value as any })}>
                <option value="all">همه معاملات</option>
                <option value="cash">فقط نقدها</option>
              </select>
            </div>
            <div className="muted-note" style={{ gridColumn: "span 2" }}>در دفتر معاملات روزنامچه همین انتخاب در نوار ابزار است و با تغییر آن پیش‌فرض ذخیره می‌شود. «فقط نقدها» معاملات با یک طرف صندوق/حساب شرکت را نشان می‌دهد.</div>
          </div>
        </div>
      </div>

      <div className="card" style={{ gridColumn: "1 / -1" }}>
        <div className="card-head">
          <div><h3>سربرگ چاپ و استیتمنت</h3><div className="sub">همین سربرگ در چاپ، PDF، Excel و بالای استیتمنت مشتری استفاده می‌شود</div></div>
          <button className="btn btn-sm btn-ghost" onClick={() => { setLh(resetLetterhead()); }}>بازگشت به پیش‌فرض</button>
        </div>
        <div className="card-body">
          <div className="letterhead-preview"><LetterheadBlock title="استیتمنت حساب" subtitle={lh.subtitle} /></div>
          <div className="grid grid-3" style={{ gap: 10 }}>
            <div className="field"><label>نام صرافی</label><input className="input" value={lh.name} onChange={(e) => patchLh({ name: e.target.value })} /></div>
            <div className="field"><label>عنوان / شعار</label><input className="input" value={lh.subtitle} onChange={(e) => patchLh({ subtitle: e.target.value })} /></div>
            <div className="field"><label>شماره تماس</label><input className="input ltr" value={lh.phone} onChange={(e) => patchLh({ phone: e.target.value })} /></div>
            <div className="field" style={{ gridColumn: "span 2" }}><label>آدرس</label><input className="input" value={lh.address} onChange={(e) => patchLh({ address: e.target.value })} /></div>
            <div className="field"><label>ایمیل</label><input className="input ltr" value={lh.email} onChange={(e) => patchLh({ email: e.target.value })} /></div>
            <div className="field" style={{ gridColumn: "1 / -1" }}><label>متن پایین سند</label><input className="input" value={lh.footer} onChange={(e) => patchLh({ footer: e.target.value })} /></div>
            <div className="field">
              <label>لوگوی صرافی</label>
              <label className="ms-file"><Upload size={15} /><span>{lh.logo ? "لوگو انتخاب شده" : "انتخاب تصویر (PNG/JPG)"}</span>
                <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => pickLogo(e.target.files?.[0])} />
              </label>
            </div>
            {lh.logo && <div className="field"><label>پیش‌نمایش لوگو</label><img src={lh.logo} alt="" style={{ width: 48, height: 48, objectFit: "contain", borderRadius: 10, border: "1px solid var(--line)" }} /><button className="btn btn-sm btn-ghost" style={{ marginTop: 6 }} onClick={() => patchLh({ logo: "" })}>حذف لوگو</button></div>}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* حساب و کاربران — نشست، نام کاربری، رمز و کاربران                   */
/* ------------------------------------------------------------------ */
function AccountTab() {
  const { user, setUser, refresh } = useApp();
  const toast = useToast();
  const [uname, setUname] = useState(user?.username || "");
  const [busyU, setBusyU] = useState(false);
  const [pw, setPw] = useState({ current: "", next: "", repeat: "" });
  const [busyP, setBusyP] = useState(false);
  const [nu, setNu] = useState({ name: "", username: "", password: "", role: "viewer" });
  const [busyN, setBusyN] = useState(false);
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const navigate = useNavigate();

  // اگر نام کاربری در تب دیگری عوض شد، ورودی این‌جا هم تازه بماند؛
  // وگرنه ذخیره با مقدار قدیمی، تغییر تب دیگر را برمی‌گرداند.
  useEffect(() => { setUname(user?.username || ""); }, [user?.username]);

  if (!user) return null;

  const roleText = user.role === "viewer" ? "ناظر" : "مدیر";

  // توابع به‌صورت const هستند تا بعد از بررسی null بودن user، تایپ‌اسکریپت
  // هم مقدار non-null را داخلشان حفظ کند (اعلان تابع hoist می‌شود و narrow نمی‌شود).
  const saveUsername = async () => {
    const next = uname.trim();
    if (!next) { toast.push("نام کاربری جدید را وارد کنید", "error"); return; }
    if (next === user.username) { toast.push("نام کاربری تغییری نکرده است"); return; }
    setBusyU(true);
    try {
      await changeUsername(user.id, next);
      const updated = { ...user, username: next };
      setSession(updated);
      setUser(updated);
      refresh();
      setUname(next);
      toast.push("نام کاربری تغییر کرد");
    } catch (e: any) {
      toast.push(t(String(e?.message || e)), "error");
    } finally {
      setBusyU(false);
    }
  };

  const savePassword = async () => {
    if (pw.next !== pw.repeat) { toast.push("رمز جدید و تکرار آن یکسان نیست", "error"); return; }
    setBusyP(true);
    try {
      await changePassword(user.id, pw.current, pw.next);
      setPw({ current: "", next: "", repeat: "" });
      toast.push("رمز عبور تغییر کرد");
    } catch (e: any) {
      toast.push(t(String(e?.message || e)), "error");
    } finally {
      setBusyP(false);
    }
  };

  const createNewUser = async () => {
    const name = nu.name.trim();
    const username = nu.username.trim();
    if (!name || !username) { toast.push("نام و نام کاربری کاربر جدید را وارد کنید", "error"); return; }
    if (nu.password.length < 5) { toast.push("رمز عبور باید حداقل ۵ حرف باشد", "error"); return; }
    setBusyN(true);
    try {
      const created = await createUserWithRecovery({ name, username, password: nu.password, role: nu.role as any });
      setCreatedKey(created.recoveryKey);
      setNu({ name: "", username: "", password: "", role: "viewer" });
      refresh();
      toast.push(`کاربر «${name}» ساخته شد — کلید بازیابی را به او بدهید`);
    } catch (e: any) {
      toast.push(t(String(e?.message || e)), "error");
    } finally {
      setBusyN(false);
    }
  };

  return (
    <div className="grid grid-2">
      <div className="card">
        <div className="card-head"><div><h3>اطلاعات حساب</h3><div className="sub">هویت فعلی شما در این سیستم</div></div></div>
        <div className="card-body">
          <div className="grid grid-2">
            <div className="stat" style={{ boxShadow: "none" }}>
              <div className="label">نام</div>
              <div className="value">{user.name}</div>
            </div>
            <div className="stat" style={{ boxShadow: "none" }}>
              <div className="label">نام کاربری</div>
              <div className="value" dir="ltr">{user.username}</div>
            </div>
            <div className="stat" style={{ boxShadow: "none" }}>
              <div className="label">نقش</div>
              <div className="value">{roleText}</div>
            </div>
            <div className="stat" style={{ boxShadow: "none" }}>
              <div className="label">شناسه</div>
              <div className="value" dir="ltr">{user.uid || String(user.id)}</div>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><div><h3>تغییر نام کاربری</h3><div className="sub">برای ورود بعدی به برنامه</div></div></div>
        <div className="card-body">
          <Field label="نام کاربری جدید" req>
            <input className="input" dir="ltr" value={uname} onChange={(e) => setUname(e.target.value)} autoComplete="off" />
          </Field>
          <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
            <button className="btn btn-primary" disabled={busyU} onClick={saveUsername}>
              {busyU ? <span className="spinner light" /> : <UserCog size={15} />} ذخیره نام کاربری
            </button>
          </div>
          <div className="notice info" style={{ marginTop: 12 }}>
            <div>نام کاربری جدید بلافاصله اعمال می‌شود و از ورود بعدی با همین نام استفاده خواهد شد.</div>
          </div>
        </div>
      </div>

      <div className="card" style={{ gridColumn: "1 / -1" }}>
        <div className="card-head"><div><h3>تغییر رمز عبور</h3><div className="sub">برای حفظ امنیت، رمز فعلی لازم است</div></div></div>
        <div className="card-body">
          <div className="grid grid-3">
            <Field label="رمز عبور فعلی" req>
              <input className="input" dir="ltr" type="password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} autoComplete="current-password" />
            </Field>
            <Field label="رمز عبور جدید" req hint="حداقل ۵ حرف">
              <input className="input" dir="ltr" type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} autoComplete="new-password" />
            </Field>
            <Field label="تکرار رمز جدید" req>
              <input className="input" dir="ltr" type="password" value={pw.repeat} onChange={(e) => setPw({ ...pw, repeat: e.target.value })} autoComplete="new-password" />
            </Field>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button className="btn btn-primary" disabled={busyP} onClick={savePassword}>
              {busyP ? <span className="spinner light" /> : <KeyRound size={15} />} تغییر رمز عبور
            </button>
          </div>
          <div className="notice info" style={{ marginTop: 12 }}>
            <div>رمز عبور باید حداقل ۵ حرف باشد و با رمز فعلی فرق کند. پس از تغییر، همچنان وارد همین نشست هستید.</div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <div><h3>خروج از حساب</h3><div className="sub">پایان نشست فعلی روی این دستگاه</div></div>
        </div>
        <div className="card-body">
          <p className="muted-note" style={{ marginTop: 0 }}>
            نشست فعلی بسته می‌شود؛ داده‌ها روی همین دستگاه می‌مانند و برای ورود دوباره نام کاربری و رمز لازم است.
          </p>
          <button className="btn" onClick={() => { logout(); setUser(null); }}>
            <LogOut size={15} /> خروج از حساب
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h3>حافظهٔ صفحه‌ها</h3></div>
        <div className="card-body">
          <p className="muted-note" style={{ marginTop: 0 }}>
            فیلترها، جستجو، شمارهٔ صفحه و تب‌های هر صفحه برای همین نشست نگه داشته می‌شوند تا با برگشت به صفحه، همان‌جا ادامه دهید.
          </p>
          <button className="btn" onClick={() => {
            clearPageMemory();
            clearScrollMemory();
            toast.push("حافظهٔ صفحه‌ها پاک شد");
          }}><RotateCcw size={14} /> پاک کردن حافظهٔ صفحه‌ها</button>
        </div>
      </div>

      {user.role === "admin" && (
        <div className="card" style={{ gridColumn: "1 / -1" }}>
          <div className="card-head">
            <div><h3>کاربران سیستم</h3><div className="sub">ساخت کاربر جدید با نقش، نام و رمز عبور</div></div>
            <div className="spacer" />
            <button className="btn btn-sm" onClick={() => navigate("/users")}><Users size={14} /> مدیریت همهٔ کاربران</button>
          </div>
          <div className="card-body">
            <div className="grid grid-4">
              <Field label="نام" req>
                <input className="input" value={nu.name} onChange={(e) => setNu({ ...nu, name: e.target.value })} />
              </Field>
              <Field label="نام کاربری" req>
                <input className="input" dir="ltr" value={nu.username} onChange={(e) => setNu({ ...nu, username: e.target.value })} autoComplete="off" />
              </Field>
              <Field label="رمز عبور" req hint="حداقل ۵ حرف">
                <input className="input" dir="ltr" type="password" value={nu.password} onChange={(e) => setNu({ ...nu, password: e.target.value })} autoComplete="new-password" />
              </Field>
              <Field label="نقش">
                <select className="select" value={nu.role} onChange={(e) => setNu({ ...nu, role: e.target.value })}>
                  <option value="admin">مدیر — دسترسی کامل</option>
                  <option value="viewer">ناظر — فقط مشاهده</option>
                </select>
              </Field>
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn btn-primary" disabled={busyN} onClick={() => void createNewUser()}>
                {busyN ? <span className="spinner light" /> : <UserPlus size={15} />} ساخت کاربر
              </button>
            </div>
            {createdKey && (
              <div className="notice warn" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginTop: 10 }}>
                <div>کلید بازیابی کاربر تازه: <b dir="ltr" style={{ letterSpacing: 1 }}>{createdKey}</b> — فقط یک بار نمایش داده می‌شود.</div>
                <button className="btn btn-sm" onClick={() => { navigator.clipboard?.writeText(createdKey); toast.push("کلید کپی شد"); }}>کپی</button>
                <button className="btn btn-sm" onClick={() => setCreatedKey(null)}>بستن</button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* ظاهر                                                                */
/* ------------------------------------------------------------------ */
function AppearanceTab() {
  const { t } = useI18n();
  const [prefs, setPrefs] = useState<Prefs>(getPrefs());
  const toast = useToast();

  useEffect(() => {
    const sync = (event: Event) => {
      const detail = (event as CustomEvent<Prefs>).detail;
      setPrefs(detail || getPrefs());
    };
    window.addEventListener("soltani:prefs", sync);
    return () => window.removeEventListener("soltani:prefs", sync);
  }, []);

  function update(patch: Partial<Prefs>) {
    const next = savePrefs(patch);
    setPrefs(next);
    applyPrefs(next);
  }

  return (
    <div className="grid grid-2">
      <div className="card">
        <div className="card-head"><div><h3>رنگ تأکیدی</h3><div className="sub">دکمه‌ها، منوی فعال و نمودارها</div></div></div>
        <div className="card-body">
          <div className="section-title" style={{ marginTop: 0 }}>تم نمایش</div>
          <div className="theme-grid">
            {THEME_META.map((th) => {
              const Icon = THEME_ICON[th.id];
              return (
                <button key={th.id} className={`theme-card ${prefs.theme === th.id ? "active" : ""}`} onClick={() => update({ theme: th.id })}>
                  <span className={`theme-swatch ${th.id}`}><i /><em /></span>
                  <b>{t(th.label)}</b>
                  <span><Icon size={12} /> {t(th.hint)}</span>
                </button>
              );
            })}
          </div>
          <div className="section-title" style={{ marginTop: 22 }}>رنگ تأکیدی</div>
          <div className="accent-grid">
            {ACCENTS.map((a) => (
              <button key={a.id} className={`accent-swatch ${prefs.accent === a.id ? "active" : ""}`} onClick={() => update({ accent: a.id })}>
                <span className="accent-dot" style={{ background: a.color }} />
                <span>{a.label}</span>
                {prefs.accent === a.id && <Check size={14} />}
              </button>
            ))}
          </div>
          <div className="section-title" style={{ marginTop: 22 }}>چگالی نمایش</div>
          <div className="seg" style={{ width: "fit-content" }}>
            <button className={prefs.density === "comfortable" ? "active" : ""} onClick={() => update({ density: "comfortable" } as Partial<Prefs>)}>راحت</button>
            <button className={prefs.density === "compact" ? "active" : ""} onClick={() => update({ density: "compact" } as Partial<Prefs>)}>فشرده</button>
          </div>
          <p className="muted-note">چگالی فشرده برای نمایش جدول‌های بزرگ و صفحه‌های کوچک مناسب‌تر است.</p>
          <div className="section-title" style={{ marginTop: 22 }}>بزرگ‌نمایی برنامه</div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <input type="range" min={60} max={150} step={5} value={prefs.zoom}
              onChange={(e) => update({ zoom: Number(e.target.value) })}
              style={{ flex: 1, accentColor: "var(--accent)" }} aria-label="بزرگ‌نمایی" />
            <button className="btn btn-sm" style={{ minWidth: 58 }} onClick={() => update({ zoom: 100 })}>{prefs.zoom}٪</button>
          </div>
          <p className="muted-note">با Ctrl + چرخ ماوس یا Ctrl + / − هم در هر صفحه تغییر می‌کند.</p>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><div><h3>پیش‌نمایش</h3><div className="sub">تغییرات بی‌درنگ اعمال می‌شوند</div></div></div>
        <div className="card-body">
          <div className="ui-preview">
            <div className="ui-preview-side">
              <Logo size={30} />
              <span className="ui-preview-nav active" />
              <span className="ui-preview-nav" />
              <span className="ui-preview-nav short" />
            </div>
            <div className="ui-preview-main">
              <div className="ui-preview-title">داشبورد</div>
              <div className="ui-preview-cards">
                <div><small>موجودی</small><b>{fmt(245000)}</b></div>
                <div><small>سود امروز</small><b>{fmt(1280)}</b></div>
              </div>
              <button className="btn btn-primary btn-sm" onClick={() => toast.push("این فقط یک پیش‌نمایش است")}>دکمهٔ اصلی</button>
            </div>
          </div>
          <div className="card-actions">
            <button className="btn" onClick={() => { setPrefs(savePrefs(DEFAULT_PREFS)); applyPrefs(DEFAULT_PREFS); }}>بازگشت به پیش‌فرض</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* حسابداری                                                             */
/* ------------------------------------------------------------------ */
function AccountingTab() {
  const { currencies, company, branchName, revision, refresh } = useApp();
  const toast = useToast();
  const [prefs, setPrefs] = useState<Prefs>(getPrefs());
  const [account, setAccount] = useState("");
  const [saving, setSaving] = useState(false);
  const [approveOpen, setApproveOpen] = useState(false);
  const { data: pendingTransactions, reload: reloadPendingTransactions } = useAsync(async () => {
    return Number(await scalar<number>(`SELECT COUNT(*) FROM transactions WHERE LOWER(COALESCE(status,'pending'))='pending'`) ?? 0);
  }, [revision]);
  const { data: customers } = useAsync(async () => {
    const [rows, saved] = await Promise.all([
      (await import("../db/database")).all<any>(
        `SELECT uid, TRIM(COALESCE(firstname,'')||' '||COALESCE(lastname,'')) AS name_full, account, type
         FROM customers ORDER BY firstname`
      ),
      getMeta("expense_account"),
    ]);
    if (saved) setAccount(saved);
    return rows;
  }, []);

  function setDefaultCurrency(uid: string) {
    const next = savePrefs({ defaultCurrency: uid });
    setPrefs(next);
    toast.push("ارز پیش‌فرض ذخیره شد");
  }

  async function saveAccount() {
    setSaving(true);
    try { await setMeta("expense_account", account); toast.push("حساب هزینه ذخیره شد"); }
    catch (e: any) { toast.push(String(e?.message || e), "error"); }
    finally { setSaving(false); }
  }

  async function approveAllTransactions() {
    try {
      const n = await approvePendingTransactions();
      toast.push(n ? `${n} انتقال تأیید شد` : "انتقالی در انتظار نبود");
      reloadPendingTransactions();
      refresh();
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
  }

  return (
    <>
    <div className="grid grid-2">
      <div className="card">
        <div className="card-head"><div><h3>ارز پیش‌فرض فرم‌ها</h3><div className="sub">برای حواله، ژورنال، تبادله و انتقالات</div></div></div>
        <div className="card-body">
          <div className="field">
            <label>ارز</label>
            <select className="select" value={prefs.defaultCurrency} onChange={(e) => setDefaultCurrency(e.target.value)}>
              <option value="">ارز اصلی سیستم (خودکار)</option>
              {currencies.map((c: any) => <option key={c.uid} value={c.uid}>{c.name} {c.symbol ? `— ${c.symbol}` : ""}</option>)}
            </select>
          </div>
          <p className="muted-note">اگر انتخاب نشود، ارزی که در جدول اسعار «ارز اصلی» علامت خورده است استفاده می‌شود.</p>
          <div className="kv" style={{ marginTop: 16 }}>
            <dt>حساب شرکت</dt><dd>{company.name || "—"}</dd>
            <dt>شعبهٔ فعال</dt><dd>{branchName || "—"}</dd>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><div><h3>حساب هزینه</h3><div className="sub">حسابی که مصارف از آن پرداخت می‌شود</div></div></div>
        <div className="card-body">
          <div className="field">
            <label>حساب</label>
            <CustomerPicker customers={customers || []} value={account} onChange={setAccount} placeholder="انتخاب حساب…" />
          </div>
          <div className="card-actions">
            <button className="btn btn-primary" disabled={saving} onClick={saveAccount}>
              {saving ? <Loader2 className="spin" size={15} /> : null} ذخیره
            </button>
          </div>
          <Notice kind="info">مصرف‌های جدید به‌صورت خودکار از این حساب پرداخت می‌شوند. اگر خالی باشد، اولین حساب از نوع مصرف استفاده می‌شود.</Notice>
        </div>
      </div>

      <div className="card" style={{ gridColumn: "1 / -1" }}>
        <div className="card-head"><div><h3>انتقالات</h3><div className="sub">تأیید گروهی انتقالات در انتظار، برای سرعت کار روزانه</div></div></div>
        <div className="card-body">
          <div className="kv">
            <dt>در انتظار تأیید</dt><dd>{fmt(pendingTransactions || 0)} انتقال</dd>
          </div>
          <Notice kind="info">
            با تأیید گروهی، وضعیت همهٔ انتقالات در انتظار «تأییدشده» می‌شود. قیدهای استیتمنت مشتریان
            (شامل اصل انتقال و کمیشن برد/رسید) حفظ می‌شوند و برای انتقالی که قید ندارد، همان قید استاندارد یک‌بار درج می‌گردد.
          </Notice>
          <div className="card-actions">
            <button className="btn btn-primary" disabled={!pendingTransactions} onClick={() => setApproveOpen(true)}>
              <CheckCheck size={15} /> تأیید تمام انتقالات پایگاه داده{pendingTransactions ? ` (${fmt(pendingTransactions)})` : ""}
            </button>
          </div>
        </div>
      </div>
    </div>
    <Confirm open={approveOpen} onClose={() => setApproveOpen(false)} onConfirm={approveAllTransactions}
      title="تأیید تمام انتقالات" danger={false} confirmText="تأیید همه"
      text={<>
        {fmt(pendingTransactions || 0)} انتقال در انتظار در کل پایگاه داده تأیید شود؟
        این عملیات قیدهای استیتمنت را حذف یا تکرار نمی‌کند و فقط وضعیت کاری انتقالات را به «تأییدشده» تغییر می‌دهد.
      </>} />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* داده و پشتیبان                                                       */
/* ------------------------------------------------------------------ */
function BackupTab() {
  const toast = useToast();
  // اطلاعات فنی (جدول‌ها، موتور، حجم) فقط برای نسخهٔ owner نمایش داده می‌شود.
  const owner = !!ownerStoredPayload();
  const { refresh } = useApp();
  const [mode, setMode] = useState<"replace" | "merge">("replace");
  const { tasks, startTask } = useBackgroundTasks();
  const importTask = tasks.find((task) => task.id === "backup-import");
  const importPayload = importTask?.result as { res: ImportResult; counts: Record<string, number> } | undefined;
  const result = importPayload?.res;
  const counts = importPayload?.counts || null;
  const busy = importTask?.status === "running";
  const progress = importTask?.status === "running" ? importTask.progress : null;
  const sqlTask = tasks.find((task) => task.id === "backup-export-sql");
  const jsonTask = tasks.find((task) => task.id === "backup-export-json");
  const exporting = sqlTask?.status === "running" ? "sql" : jsonTask?.status === "running" ? "json" : "";
  const xprogress = sqlTask?.status === "running" ? sqlTask.progress : jsonTask?.status === "running" ? jsonTask.progress : null;
  const fileRef = useRef<HTMLInputElement>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const { data } = useAsync(async () => ({
    size: await databaseSize(),
    stats: await databaseStats(),
  }), []);

  async function doReset() {
    if (!isAdmin()) { toast.push("فقط مدیر سیستم می‌تواند داده‌ها را پاک کند", "error"); return; }
    setResetBusy(true);
    try {
      await resetDatabase();
      await initDatabase();
      clearSession();
      toast.push("دیتابیس خالی شد — برنامه بازنشانی می‌شود");
      setTimeout(() => location.reload(), 1000);
    } catch (e: any) { toast.push(String(e?.message || e), "error"); }
    finally { setResetBusy(false); setConfirmReset(false); }
  }

  const totalRows = data?.stats.reduce((s, t) => s + t.rows, 0) ?? 0;

  async function verifyCounts(): Promise<Record<string, number>> {
    const tables = ["customers", "currencies", "journal", "statement", "transactions", "sent_hawala", "recieved_hawala", "exchange", "cheques", "expenses"];
    const out: Record<string, number> = {};
    for (const t of tables) {
      try { out[t] = Number((await scalar<number>(`SELECT COUNT(*) FROM "${t}"`)) ?? 0); } catch { out[t] = 0; }
    }
    return out;
  }

  async function handleImport(file: File) {
    if (!isAdmin()) { toast.push("فقط مدیر سیستم می‌تواند بکاپ وارد کند", "error"); return; }
    if (mode === "replace" && !confirm("داده‌های فعلی با محتوای این فایل جایگزین شوند؟")) return;
    await startTask({
      id: "backup-import",
      title: t("بازیابی بکاپ"),
      run: async (report) => {
        try {
          report({ percent: 1, message: `آماده‌سازی فایل ${(file.size / 1024 / 1024).toFixed(1)} MB…` });
          const res = await importSqlFile(file, {
            replace: mode === "replace",
            onProgress: (p: ImportProgress) => report({ percent: p.percent, message: p.message }),
          });
          await setMeta("demo_seeded", "0");
          await setMeta("blank_start", "1");
          await ensureDefaultAdmin();
          const c = await verifyCounts();
          if (!c.customers) res.errors.push("هیچ مشتری‌ای وارد نشد — ساختار فایل با برنامه سازگار نبود");
          if (res.sourceRows && res.rows < res.sourceRows) {
            res.errors.push(`از ${fmt(res.sourceRows)} ردیف داخل فایل، ${fmt(res.rows)} ردیف وارد شد — بقیه در دستورهای ناخوانا بودند`);
          }
          try { await refresh(); } catch { /* داده‌ها وارد شده‌اند؛ فقط رابط را تازه می‌کنیم */ }
          toast.push(res.errors.length ? `وارد شد با ${res.errors.length} هشدار — جزئیات را ببینید` : `بکاپ وارد شد — ${fmt(res.rows)} ردیف`,
            res.errors.length ? "error" : undefined);
          return { res, counts: c };
        } catch (e: any) {
          toast.push(String(e?.message || e), "error");
          throw e;
        }
      },
    });
  }

  async function exportSql() {
    const name = `sarafi-soltani-backup-${todaySql()}.sql`;
    await startTask({
      id: "backup-export-sql",
      title: t("خروجی کامل SQL"),
      cancellable: true,
      run: async (report, signal) => {
        try {
          report({ percent: 0, message: t("آماده‌سازی خروجی…") });
          const saved = await exportSqlBackup(name, (p) => report({ percent: p.percent, message: p.message }), signal);
          if (saved) toast.push("بکاپ کامل با موفقیت ذخیره شد");
          return saved;
        } catch (e: any) {
          if (e?.name === "AbortError") throw e;
          toast.push(String(e?.message || e), "error");
          throw e;
        }
      },
    });
  }

  async function exportJson() {
    const name = `sarafi-soltani-data-${todaySql()}.json`;
    await startTask({
      id: "backup-export-json",
      title: t("خروجی JSON"),
      cancellable: true,
      run: async (report, signal) => {
        try {
          report({ percent: 0, message: t("آماده‌سازی خروجی…") });
          const saved = await exportJsonBackup(name, (p) => report({ percent: p.percent, message: p.message }), signal);
          if (saved) toast.push("خروجی JSON کامل ذخیره شد");
          return saved;
        } catch (e: any) {
          if (e?.name === "AbortError") throw e;
          toast.push(String(e?.message || e), "error");
          throw e;
        }
      },
    });
  }

  return (
    <>
      {owner && (
        <div className="grid grid-3" style={{ marginBottom: 16 }}>
        <div className="stat"><div className="label">حجم پایگاه‌داده</div><div className="value" dir="ltr">{((data?.size || 0) / 1024 / 1024).toFixed(1)} <small>MB</small></div><div className="foot">ذخیره‌سازی محلی</div></div>
        <div className="stat"><div className="label">کل ردیف‌ها</div><div className="value">{fmt(totalRows)}</div><div className="foot">{data?.stats.length || 0} جدول دارای داده</div></div>
        <div className="stat"><div className="label">ساختار</div><div className="value">{TABLES.length}</div><div className="foot">جدول سازگار با Mastersoft</div></div>
      </div>
      )}
      <div className="grid grid-2">
        <div className="card">
          <div className="card-head"><div><h3>گرفتن بکاپ</h3><div className="sub">خروجی کامل و قابل بازیابی</div></div></div>
          <div className="card-body">
            <p className="muted-note" style={{ marginTop: 0 }}>
              بکاپ SQL همهٔ جدول‌ها را با ساختار اصلی Mastersoft تولید می‌کند و در همین برنامه یا نسخهٔ قدیمی قابل بازیابی است.
            </p>
            <div className="grid" style={{ gap: 8 }}>
              <button className="btn btn-primary" disabled={!!exporting || busy} onClick={exportSql}>
                {exporting === "sql" ? <Loader2 className="spin" size={16} /> : <HardDriveDownload size={16} />} خروجی کامل SQL
              </button>
              <button className="btn" disabled={!!exporting || busy} onClick={exportJson}>
                {exporting === "json" ? <Loader2 className="spin" size={16} /> : <FileJson size={16} />} خروجی JSON
              </button>
            </div>
            {!!exporting && xprogress && (
              <div style={{ marginTop: 12 }}>
                <div className="progress-meta"><span>{xprogress.message}</span><span>{xprogress.percent}٪</span></div>
                <div className="progress"><i style={{ width: `${Math.max(2, xprogress.percent)}%` }} /></div>
              </div>
            )}
            <p className="muted-note">
              فایل‌های چندگیگابایتی به‌صورت جریانی روی دیسک نوشته می‌شوند و هرگز کل بکاپ در حافظهٔ برنامه ساخته نمی‌شود.
            </p>
            <Notice kind="info" title="نگهداری ایمن">
              بکاپ شامل معلومات هویتی مشتریان است؛ آن را در جای امن نگه دارید و در کانال عمومی منتشر نکنید.
            </Notice>
          </div>
        </div>
        <div className="card">
          <div className="card-head"><div><h3>بازیابی بکاپ</h3><div className="sub">دامپ SQL مای‌اس‌کیوال / Mastersoft</div></div></div>
          <div className="card-body">
            <Notice kind="warn" title="قبل از بازیابی">
              از داده‌های فعلی بکاپ بگیرید. «جایگزینی کامل» همهٔ داده‌ها را پاک می‌کند؛ «ادغام» ردیف‌های هم‌شناسه را به‌روزرسانی می‌کند.
            </Notice>
            <div className="seg" style={{ margin: "14px 0", width: "fit-content" }}>
              <button className={mode === "replace" ? "active" : ""} onClick={() => setMode("replace")}>جایگزینی کامل</button>
              <button className={mode === "merge" ? "active" : ""} onClick={() => setMode("merge")}>ادغام</button>
            </div>
            <input ref={fileRef} type="file" accept=".sql,.txt,text/plain" style={{ display: "none" }}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) handleImport(f); e.target.value = ""; }} />
            <button className="btn btn-primary" disabled={busy || !!exporting} onClick={() => fileRef.current?.click()}>
              {busy ? <Loader2 className="spin" size={16} /> : <Upload size={16} />} انتخاب فایل بکاپ
            </button>
            <div className="muted-note" style={{ marginTop: 10 }}>
              فایل‌های چند گیگابایتی به‌صورت جریانی خوانده می‌شوند و کامل در حافظه بار نمی‌شوند.
            </div>

            {progress && (
              <div style={{ marginTop: 16 }}>
                <div className="progress-meta"><span>{progress.message}</span><span>{progress.percent}٪</span></div>
                <div className="progress"><i style={{ width: `${progress.percent}%` }} /></div>
              </div>
            )}

            {result && (
              <div className={`notice ${result.errors.length ? "warn" : "ok"}`} style={{ marginTop: 14, display: "block" }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", fontWeight: 700, marginBottom: 4 }}>
                  {result.errors.length ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />} بازیابی کامل شد
                </div>
                <div style={{ fontSize: 11, lineHeight: 2 }}>
                  {fmt(result.rows)} ردیف در {result.tables} جدول · {(result.durationMs / 1000).toFixed(1)} ثانیه
                  {result.skipped > 0 && <> · {result.skipped} دستور نادیده گرفته شد</>}
                </div>
                {counts && (
                  <div className="import-counts">
                    {([["customers", "مشتری"], ["currencies", "ارز"], ["journal", "ژورنال"], ["statement", "سند"], ["sent_hawala", "ارسالی"], ["recieved_hawala", "دریافتی"], ["transactions", "انتقال"], ["exchange", "تبادله"], ["cheques", "چک"], ["expenses", "مصرف"]] as [string, string][]).map(([k, label]) => (
                      <div key={k}><span>{label}</span><b dir="ltr">{fmt(counts[k] || 0)}</b></div>
                    ))}
                  </div>
                )}
                {result.errors.length > 0 && (
                  <ul style={{ margin: "8px 0 0", paddingInlineStart: 16, fontSize: 10 }}>
                    {result.errors.slice(0, 5).map((e, i) => <li key={i}>{e}</li>)}
                  </ul>
                )}
                <button className="btn btn-sm" style={{ marginTop: 10 }} onClick={() => location.reload()}>
                  <RefreshCw size={13} /> بارگذاری مجدد برنامه
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="span-full">
          <FullBackupSettings />
        </div>
      </div>

      <div className="grid grid-2">
        {owner && (
        <div className="card">
          <div className="card-head"><h3>جدول‌های پایگاه‌داده</h3><div className="spacer" /><span className="chip gray">{data?.stats.length || 0} دارای داده</span></div>
          <div className="table-wrap" style={{ maxHeight: 340, overflow: "auto" }}>
            <table className="tbl">
              <thead><tr><th>جدول</th><th className="ltr">ردیف</th></tr></thead>
              <tbody>
                {(data?.stats || []).map((t) => <tr key={t.table}><td><span dir="ltr">{t.table}</span></td><td className="ltr">{fmt(t.rows)}</td></tr>)}
              </tbody>
            </table>
          </div>
        </div>
        )}
        <div className="settings-stack">
        <div className="card">
          <div className="card-head"><h3>وضعیت داده‌ها</h3></div>
          <div className="card-body">
            {owner && (
              <div className="kv">
                <dt>جدول‌های دارای داده</dt><dd>{data?.stats.length || 0}</dd>
                <dt>کل ردیف‌ها</dt><dd>{fmt(totalRows)}</dd>
                <dt>حجم پایگاه‌داده</dt><dd dir="ltr">{((data?.size || 0) / 1024 / 1024).toFixed(1)} MB</dd>
                <dt>موتور</dt><dd>{isTauri() ? "SQLite محلی" : "IndexedDB مرورگر"}</dd>
              </div>
            )}
            <Notice kind="info" title="نگهداری ایمن">
              بکاپ شامل معلومات هویتی مشتریان است؛ آن را در جای امن نگه دارید و در کانال عمومی منتشر نکنید.
            </Notice>
          </div>
        </div>
        <div className="card">
          <div className="card-head"><h3>منطقهٔ خطر</h3></div>
          <div className="card-body">
            <p className="muted-note" style={{ marginTop: 0 }}>پاک‌سازی کامل، همهٔ اسناد، مشتریان و کاربران را حذف می‌کند و فقط حساب‌های سیستمی و کاربر پیش‌فرض باقی می‌مانند. این عمل برگشت‌پذیر نیست.</p>
            {!confirmReset ? (
              <button className="btn btn-danger" onClick={() => setConfirmReset(true)}><RotateCcw size={15} /> پاک‌سازی کامل داده‌ها</button>
            ) : (
              <div className="notice danger">
                <div>
                  <b>آیا مطمئن هستید؟</b> پیش از ادامه بکاپ بگیرید.
                  <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                    <button className="btn btn-sm btn-danger" disabled={resetBusy} onClick={doReset}>{resetBusy ? <Loader2 className="spin" size={14} /> : null} بلی، پاک کن</button>
                    <button className="btn btn-sm" onClick={() => setConfirmReset(false)}>انصراف</button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* سیستم                                                               */
/* ------------------------------------------------------------------ */
function SystemTab() {
  const owner = !!ownerStoredPayload();
  const { data } = useAsync(async () => ({
    size: await databaseSize(),
    demo: await getMeta("demo_seeded"),
  }), []);

  return (
    <div className="grid grid-2">
      <div className="card">
        <div className="card-head"><h3>اطلاعات برنامه</h3></div>
        <div className="card-body">
          <div className="kv">
            <dt>برنامه</dt><dd>صرافی سلطانی — نسخهٔ ۱.۰</dd>
            {owner && <>
              <dt>حالت اجرا</dt><dd>{isTauri() ? "دسکتاپ (Tauri)" : "وب / PWA"}</dd>
              <dt>ذخیره‌سازی</dt><dd>{isTauri() ? "فایل SQLite محلی" : "IndexedDB مرورگر"}</dd>
              <dt>حجم داده</dt><dd dir="ltr">{((data?.size || 0) / 1024 / 1024).toFixed(1)} MB</dd>
              <dt>جدول‌ها</dt><dd>{TABLES.length}</dd>
            </>}
            <dt>وضعیت داده</dt><dd>{data?.demo === "1" ? "دادهٔ نمونه" : "دادهٔ واقعی"}</dd>
          </div>
          <Notice kind="ok" title="کاملاً آفلاین">داده‌ها فقط روی همین دستگاه ذخیره می‌شوند و برنامه به اینترنت نیاز ندارد.</Notice>
        </div>
      </div>

      <LicenseInfoCard />
    </div>
  );
}
