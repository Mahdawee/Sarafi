import { useEffect, useState } from "react";
import { Check, Copy, KeyRound, ShieldCheck, Sparkles, UserRound } from "lucide-react";
import { createUserWithRecovery, login } from "../db/auth";
import { setMeta } from "../db/database";
import { useApp } from "../state/app";
import { activateLicenseText } from "../license/activate";
import { currentDeviceCode } from "../license/license";
import { FREE_LIMITS } from "../license/quota";
import type { SessionUser } from "../state/session";

type Step = "welcome" | "license" | "account" | "recovery";

const TRIAL_ITEMS = [
  { label: "مشتری", value: FREE_LIMITS.customers },
  { label: "حواله ارسالی", value: FREE_LIMITS.sent },
  { label: "حواله دریافتی", value: FREE_LIMITS.received },
  { label: "سند جمع/بنام", value: FREE_LIMITS.journal },
  { label: "انتقال", value: FREE_LIMITS.transactions },
  { label: "چک", value: FREE_LIMITS.cheques },
];

/**
 * راه‌اندازی اول برنامه: وقتی هیچ کاربری در پایگاه‌داده نیست، کاربر خودش
 * نام، نام کاربری و رمز را تعیین می‌کند و از نوع نسخه (آزمایشی یا کامل) آگاه می‌شود.
 * کاربر پیش‌فرض با رمز ثابت ساخته نمی‌شود.
 */
export function Setup({ onDone }: { onDone: () => void }) {
  const { setUser } = useApp();
  const [step, setStep] = useState<Step>("welcome");
  const [device, setDevice] = useState("");
  const [copied, setCopied] = useState(false);
  const [licenseText, setLicenseText] = useState("");
  const [licensed, setLicensed] = useState(false);
  const [licenseError, setLicenseError] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: "", username: "", password: "", confirm: "" });
  const [formError, setFormError] = useState("");
  const [recovery, setRecovery] = useState<{ key: string; user: SessionUser } | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => { void currentDeviceCode().then(setDevice).catch(() => setDevice("")); }, []);

  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setCopied(true); window.setTimeout(() => setCopied(false), 1500); }
    catch { /* noop */ }
  }

  async function activate() {
    if (!licenseText.trim() || busy) return;
    setBusy(true);
    setLicenseError("");
    const res = await activateLicenseText(licenseText);
    setBusy(false);
    if (!res.ok) { setLicenseError(res.error); return; }
    setLicensed(true);
    setLicenseText("");
    setStep("account");
  }

  async function createAccount() {
    if (busy) return;
    const name = form.name.trim();
    const username = form.username.trim();
    if (!name) return setFormError("نام کامل را وارد کنید.");
    if (username.length < 3 || /\s/.test(username)) return setFormError("نام کاربری باید حداقل ۳ حرف و بدون فاصله باشد.");
    if (form.password.length < 5) return setFormError("رمز عبور باید حداقل ۵ حرف باشد.");
    if (form.password !== form.confirm) return setFormError("تکرار رمز با رمز عبور یکی نیست.");
    setFormError("");
    setBusy(true);
    try {
      const { recoveryKey } = await createUserWithRecovery({
        name, username, password: form.password, role: "admin", language: "fa", status: "active",
      });
      const res = await login(username, form.password);
      if (!res.ok || !res.user) throw new Error(res.error || "ورود پس از ساخت حساب ناموفق بود");
      await setMeta("setup_done", "1");
      setRecovery({ key: recoveryKey, user: res.user });
      setStep("recovery");
    } catch (e: any) {
      setFormError(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  }

  function enter() {
    if (!recovery) return;
    setUser(recovery.user);
    onDone();
  }

  return (
    <div className="setup-shell">
      <div className="setup-card">
        <div className="setup-brand">
          <span className="setup-mark"><Sparkles size={18} /></span>
          <div>
            <b>صرافی سلطانی</b>
            <span>راه‌اندازی اول</span>
          </div>
          <ol className="setup-steps" aria-label="مراحل">
            {(["welcome", "license", "account", "recovery"] as Step[]).map((s, i) => (
              <li key={s} className={s === step ? "current" : ["welcome", "license", "account", "recovery"].indexOf(step) > i ? "done" : ""}>{i + 1}</li>
            ))}
          </ol>
        </div>

        {step === "welcome" && (
          <div className="setup-body">
            <h1>خوش آمدید</h1>
            <p className="setup-lead">پیش از شروع، نوع نسخه‌ای را که استفاده می‌کنید انتخاب کنید.</p>
            <div className="setup-options">
              <button type="button" className="setup-option" onClick={() => setStep("account")}>
                <span className="setup-option-icon trial"><UserRound size={18} /></span>
                <span className="setup-option-copy">
                  <b>شروع با نسخهٔ آزمایشی</b>
                  <small>برای هر نوع سند محدودیت دارد و بعداً با لایسنس کامل می‌شود.</small>
                </span>
              </button>
              <button type="button" className="setup-option" onClick={() => setStep("license")}>
                <span className="setup-option-icon full"><KeyRound size={18} /></span>
                <span className="setup-option-copy">
                  <b>نسخهٔ کامل — لایسنس دارم</b>
                  <small>متن لایسنس را که از فروشنده گرفته‌اید وارد کنید.</small>
                </span>
              </button>
            </div>
            <div className="setup-limits">
              <div className="setup-limits-title">محدودیت‌های نسخهٔ آزمایشی</div>
              <div className="setup-limits-grid">
                {TRIAL_ITEMS.map((item) => (
                  <span key={item.label}><small>{item.label}</small><b>{item.value}</b></span>
                ))}
              </div>
            </div>
          </div>
        )}

        {step === "license" && (
          <div className="setup-body">
            <h1>فعال‌سازی لایسنس</h1>
            <p className="setup-lead">متن لایسنس (فایل <span dir="ltr">.license.txt</span>) را اینجا بچسبانید.</p>
            <textarea className="setup-textarea" dir="ltr" spellCheck={false} value={licenseText}
              onChange={(e) => setLicenseText(e.target.value)} placeholder="v1.…" />
            {licenseError && <div className="setup-error" role="alert">{licenseError}</div>}
            <div className="setup-device">
              <div>
                <small>کد این دستگاه (برای خرید یا تمدید لازم است)</small>
                <b dir="ltr">{device || "…"}</b>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => copy(device)} disabled={!device}>
                {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "کپی شد" : "کپی"}
              </button>
            </div>
            <div className="setup-actions">
              <button type="button" className="btn" onClick={() => setStep("welcome")}>بازگشت</button>
              <button type="button" className="btn btn-gold" disabled={!licenseText.trim() || busy} onClick={() => void activate()}>
                <ShieldCheck size={15} /> فعال‌سازی و ادامه
              </button>
            </div>
            <button type="button" className="setup-link" onClick={() => { setLicenseError(""); setStep("account"); }}>
              فعلاً با نسخهٔ آزمایشی ادامه می‌دهم
            </button>
          </div>
        )}

        {step === "account" && (
          <div className="setup-body">
            <h1>حساب مدیر</h1>
            <p className="setup-lead">
              {licensed ? "لایسنس فعال شد. " : "شما از نسخهٔ آزمایشی استفاده می‌کنید. "}
              نام و رمز ورود را خودتان تعیین کنید؛ این اطلاعات را جای امن نگه دارید.
            </p>
            <div className="setup-form">
              <label className="setup-field">
                <span>نام کامل</span>
                <input className="input" value={form.name} autoFocus onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </label>
              <label className="setup-field">
                <span>نام کاربری</span>
                <input className="input ltr" dir="ltr" autoComplete="username" value={form.username}
                  onChange={(e) => setForm({ ...form, username: e.target.value })} />
              </label>
              <label className="setup-field">
                <span>رمز عبور <em>(حداقل ۵ حرف)</em></span>
                <input className="input ltr" dir="ltr" type="password" autoComplete="new-password" value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })} />
              </label>
              <label className="setup-field">
                <span>تکرار رمز عبور</span>
                <input className="input ltr" dir="ltr" type="password" autoComplete="new-password" value={form.confirm}
                  onChange={(e) => setForm({ ...form, confirm: e.target.value })}
                  onKeyDown={(e) => { if (e.key === "Enter") void createAccount(); }} />
              </label>
            </div>
            {formError && <div className="setup-error" role="alert">{formError}</div>}
            <div className="setup-actions">
              <button type="button" className="btn" onClick={() => setStep(licensed ? "license" : "welcome")}>بازگشت</button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void createAccount()}>
                {busy ? "در حال ساخت حساب…" : "ساخت حساب و ادامه"}
              </button>
            </div>
          </div>
        )}

        {step === "recovery" && recovery && (
          <div className="setup-body">
            <h1>کلید بازیابی</h1>
            <p className="setup-lead">
              این کلید را یک‌بار نشان می‌دهیم. اگر رمز عبورتان را فراموش کنید، بدون اینترنت با همین کلید می‌توانید رمز تازه بگذارید.
              آن را در جای امن ذخیره کنید.
            </p>
            <div className="setup-recovery">
              <code dir="ltr">{recovery.key}</code>
              <button type="button" className="btn btn-sm" onClick={() => copy(recovery.key)}>
                {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "کپی شد" : "کپی"}
              </button>
            </div>
            <label className="setup-check">
              <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
              <span>کلید بازیابی را ذخیره کردم</span>
            </label>
            <div className="setup-actions">
              <button type="button" className="btn btn-primary" disabled={!saved} onClick={enter}>ورود به برنامه</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default Setup;
