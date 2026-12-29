import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, Eye, EyeOff, LogIn } from "lucide-react";
import { login, resetPasswordWithRecovery } from "../db/auth";
import { Modal, useToast } from "../components/ui";
import { useApp } from "../state/app";
import { getMeta } from "../db/database";
import { LanguageSwitch } from "../components/LanguageSwitch";
import { useI18n, t } from "../i18n/runtime";
import { Logo } from "../components/ui";

export default function Login() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [demo, setDemo] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [fg, setFg] = useState({ username: "", key: "", pw: "", repeat: "" });
  const [fgBusy, setFgBusy] = useState(false);
  const [fgError, setFgError] = useState("");
  const { setUser } = useApp();
  const toast = useToast();
  const navigate = useNavigate();
  useI18n();

  useEffect(() => {
    // حساب‌های نمونه فقط تا وقتی نصب تازه است؛ بعد از راه‌اندازی، کاربر خودش حساب دارد.
    void Promise.all([getMeta("demo_seeded"), getMeta("setup_done")])
      .then(([seeded, done]) => setDemo(seeded === "1" && done !== "1"));
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      const r = await login(username, password);
      if (!r.ok) { setError(r.error || "ورود ناموفق"); return; }
      setUser(r.user!);
      navigate("/", { replace: true });
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally { setBusy(false); }
  }

  function quick(u: string, p: string) {
    setUsername(u); setPassword(p); setError("");
  }

  async function submitForgot() {
    if (fgBusy) return;
    setFgError("");
    if (fg.pw !== fg.repeat) { setFgError("رمز جدید و تکرار آن یکسان نیست"); return; }
    setFgBusy(true);
    try {
      await resetPasswordWithRecovery(fg.username, fg.key, fg.pw);
      setForgot(false);
      setFg({ username: "", key: "", pw: "", repeat: "" });
      setUsername(fg.username);
      setPassword("");
      setError("");
      toast.push("رمز عبور بازنشانی شد؛ حالا با رمز جدید وارد شوید");
    } catch (e: any) {
      setFgError(String(e?.message || e));
    } finally {
      setFgBusy(false);
    }
  }

  // Caps Lock روشن با کلید حروف بزرگ: هشدار زیر فیلد رمز نمایش داده می‌شود.
  function trackCaps(e: React.SyntheticEvent) {
    const ne = e.nativeEvent as unknown as { getModifierState?: (k: string) => boolean };
    setCapsLock(!!ne.getModifierState?.("CapsLock"));
  }

  return (
    <div className="ms-login">
      <aside className="ms-login-aside">
        <div className="ms-login-brand"><Logo size={42} /><b>صرافی سلطانی</b></div>
        <div className="ms-login-hero">
          <span className="eyebrow">مدیریت حرفه‌ای صرافی</span>
          <h1>دقیق، سریع و آرام.</h1>
          <p>حساب‌ها، حواله‌ها، اسعار و گزارش‌ها — همه در یک جای امن و کاملاً آفلاین.</p>
        </div>
        <div className="ms-login-foot">نسخهٔ ۱.۰ · داده‌ها فقط روی دستگاه شما</div>
      </aside>
      <section className="ms-login-content">
        <div className="ms-login-lang"><LanguageSwitch variant="inline" /></div>
        <div className="ms-login-form">
          <div className="ms-login-logo">
            <Logo size={56} />
          </div>
          <h3>ورود به حساب</h3>
          <p className="ms-login-sub">برای ادامه، نام کاربری و رمز عبور خود را وارد کنید</p>

          {error && (
            <div className="ms-login-error" role="alert" style={{ display: "flex", alignItems: "center", gap: 7 }}>
              <AlertTriangle size={14} style={{ flexShrink: 0 }} />
              <span>{t(error)}</span>
            </div>
          )}

          <form onSubmit={submit} className="ms-login-body">
            <div className="form-group">
              <input className="input ms-login-input ltr" value={username} onChange={(e) => setUsername(e.target.value)}
                placeholder="نام کاربری" autoComplete="username" autoFocus />
            </div>
            <div className="form-group">
              <div className="pw-wrap">
                <input className="input ms-login-input ltr" type={showPassword ? "text" : "password"} value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyUp={trackCaps} onKeyDown={trackCaps} onFocus={trackCaps}
                  onBlur={() => setCapsLock(false)}
                  placeholder="رمز عبور" autoComplete="current-password" />
                <button type="button" className="pw-eye"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "پنهان کردن رمز" : "نمایش رمز"}
                  title={showPassword ? "پنهان کردن رمز" : "نمایش رمز"}>
                  {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
              {capsLock && (
                <div className="caps-warn" role="status">
                  <AlertTriangle size={13} />
                  <span>Caps Lock روشن است؛ حروف بزرگ تایپ می‌شود</span>
                </div>
              )}
            </div>
            <div className="ms-login-action">
              <button type="submit" className="btn ms-login-btn" disabled={busy}>
                {busy ? <><span className="spinner light" /> در حال ورود…</> : <><LogIn size={16} /> ورود</>}
              </button>
            </div>
          </form>

          <button type="button" className="ms-login-forgot" onClick={() => { setFgError(""); setFg({ ...fg, username }); setForgot(true); }}>
            رمز عبور را فراموش کردم؟
          </button>

          {demo && (
            <div className="ms-login-demo">
              <button type="button" className="btn btn-sm" onClick={() => quick("admin", "admin123")}>admin / admin123</button>
              <button type="button" className="btn btn-sm" onClick={() => quick("viewer", "viewer123")}>viewer / viewer123</button>
            </div>
          )}
        </div>
      </section>

      <Modal open={forgot} onClose={() => setForgot(false)} title="بازنشانی رمز عبور"
        sub="بدون اینترنت — با کلید بازیابی"
        footer={<>
          <button className="btn btn-primary" disabled={fgBusy} onClick={() => void submitForgot()}>
            {fgBusy ? <span className="spinner light" /> : null} بازنشانی رمز
          </button>
          <button className="btn" onClick={() => setForgot(false)}>انصراف</button>
        </>}>
        <div className="notice info" style={{ marginTop: 0 }}>
          <div>کلید بازیابی (SRF-…) هنگام ساخت حساب به شما داده شده است. اگر کلید ندارید، از مدیر سیستم بخواهید رمز شما را بازنشانی کند.</div>
        </div>
        {fgError && <div className="ms-login-error" role="alert" style={{ display: "flex", alignItems: "center", gap: 7 }}><AlertTriangle size={14} /><span>{t(fgError)}</span></div>}
        <div className="grid grid-2" style={{ marginBottom: 4 }}>
          <div className="field"><label>نام کاربری</label>
            <input className="input ltr" value={fg.username} onChange={(e) => setFg({ ...fg, username: e.target.value })} autoComplete="username" />
          </div>
          <div className="field"><label>کلید بازیابی</label>
            <input className="input ltr" placeholder="SRF-XXXX-XXXX-XXXX" value={fg.key} onChange={(e) => setFg({ ...fg, key: e.target.value })} autoComplete="off" />
          </div>
          <div className="field"><label>رمز عبور جدید</label>
            <input className="input ltr" type="password" value={fg.pw} onChange={(e) => setFg({ ...fg, pw: e.target.value })} autoComplete="new-password" />
          </div>
          <div className="field"><label>تکرار رمز جدید</label>
            <input className="input ltr" type="password" value={fg.repeat} onChange={(e) => setFg({ ...fg, repeat: e.target.value })} autoComplete="new-password" />
          </div>
        </div>
      </Modal>
    </div>
  );
}
