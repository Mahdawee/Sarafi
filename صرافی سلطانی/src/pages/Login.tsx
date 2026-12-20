import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { login } from "../db/auth";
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
  const [demo, setDemo] = useState(false);
  const { setUser } = useApp();
  const navigate = useNavigate();
  useI18n();

  useEffect(() => { getMeta("demo_seeded").then((v) => setDemo(v === "1")); }, []);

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

          {error && <div className="ms-login-error">{t(error)}</div>}

          <form onSubmit={submit} className="ms-login-body">
            <div className="form-group">
              <input className="input ms-login-input ltr" value={username} onChange={(e) => setUsername(e.target.value)}
                placeholder="نام کاربری" autoComplete="username" autoFocus />
            </div>
            <div className="form-group">
              <input className="input ms-login-input ltr" type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                placeholder="رمز عبور" autoComplete="current-password" />
            </div>
            <div className="ms-login-action">
              <button type="submit" className="btn btn-gold ms-login-btn" disabled={busy}>
                {busy ? "..." : "ورود"}
              </button>
            </div>
          </form>

          {demo && (
            <div className="ms-login-demo">
              <button type="button" className="btn btn-sm" onClick={() => quick("admin", "admin123")}>admin / admin123</button>
              <button type="button" className="btn btn-sm" onClick={() => quick("manager", "manager123")}>manager / manager123</button>
              <button type="button" className="btn btn-sm" onClick={() => quick("viewer", "viewer123")}>viewer / viewer123</button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
