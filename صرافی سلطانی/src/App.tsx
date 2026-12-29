import { lazy, Suspense, useEffect, useState } from "react";
import { HashRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AlertTriangle, RotateCw } from "lucide-react";
import { initDatabase, isDatabaseReadOnly } from "./db/database";
import { ensureSeed } from "./db/seed";
import { ensureDefaultAdmin } from "./db/auth";
import { getMeta } from "./db/database";
import { Setup } from "./pages/Setup";
import { ensureOpeningBalanceStatements, ensureTradeStatements } from "./db/accounting";
import { useI18n, t } from "./i18n/runtime";
import { AppProvider, useApp } from "./state/app";
import { BackgroundTasksProvider } from "./state/tasks";
import { ToastProvider, Logo, Loading } from "./components/ui";
import { Layout } from "./components/Layout";
import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";

// صفحه‌ها به‌صورت تنبل بارگذاری می‌شوند تا راه‌اندازی اولیه سبک و سریع باشد.
const Journal = lazy(() => import("./pages/Journal"));
const SentHawala = lazy(() => import("./pages/SentHawala"));
const ReceivedHawala = lazy(() => import("./pages/ReceivedHawala"));
const Exchange = lazy(() => import("./pages/Exchange"));
const Transactions = lazy(() => import("./pages/Transactions"));
const Customers = lazy(() => import("./pages/Customers"));
const CustomerNew = lazy(() => import("./pages/CustomerNew"));
const CustomerProfile = lazy(() => import("./pages/CustomerProfile"));
const Cheques = lazy(() => import("./pages/Cheques"));
const Expenses = lazy(() => import("./pages/Expenses"));
const Accounts = lazy(() => import("./pages/Accounts"));
const Currencies = lazy(() => import("./pages/Currencies"));
const Reports = lazy(() => import("./pages/Reports"));
const Roznamcha = lazy(() => import("./pages/Roznamcha"));
const Settings = lazy(() => import("./pages/Settings"));
const Activity = lazy(() => import("./pages/Activity"));
const Users = lazy(() => import("./pages/Users"));

function Boot({ progress, error, onRetry }: { progress: string; error?: string | null; onRetry?: () => void }) {
  const p = Math.min(100, Math.max(4, Number(progress.match(/(\d+)/)?.[1] ?? 12)));
  return (
    <div className="boot">
      <div className="boot-card">
        <div className="boot-logo"><Logo size={86} /></div>
        <h1>صرافی سلطانی</h1>
        <p>سیستم مدیریت صرافی</p>
        {!error ? (
          <>
            <div className="boot-bar"><i style={{ width: `${p}%` }} /></div>
            <div className="boot-msg">{t(progress)}</div>
          </>
        ) : (
          <>
            <div className="boot-error">
              <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6, fontWeight: 700 }}>
                <AlertTriangle size={16} /> راه‌اندازی ناموفق بود
              </div>
              {t(error)}
              <button className="btn btn-gold" style={{ marginTop: 12 }} onClick={onRetry}>
                <RotateCw size={15} /> تلاش دوباره
              </button>
            </div>
            <div className="boot-msg">اگر مشکل ادامه یافت، حافظهٔ مرورگر را پاک نکنید؛ از بکاپ خود استفاده کنید.</div>
          </>
        )}
      </div>
    </div>
  );
}

function Protected({ children }: { children: React.ReactNode }) {
  const { user } = useApp();
  const location = useLocation();
  if (!user) return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  return (
    <Layout>
      <Suspense fallback={<Loading text="در حال باز کردن صفحه…" />}>{children}</Suspense>
    </Layout>
  );
}

function Shell({ setupPending, onSetupDone }: { setupPending: boolean; onSetupDone: () => void }) {
  const { user } = useApp();
  const { lang } = useI18n();
  if (setupPending) return <Setup onDone={onSetupDone} />;
  return (
    <Routes key={lang}>
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <Login />} />
      <Route path="/" element={<Protected><Dashboard /></Protected>} />
      <Route path="/roznamcha" element={<Protected><Roznamcha /></Protected>} />
      <Route path="/journal" element={<Protected><Journal /></Protected>} />
      <Route path="/sent" element={<Protected><SentHawala /></Protected>} />
      <Route path="/received" element={<Protected><ReceivedHawala /></Protected>} />
      <Route path="/exchange" element={<Protected><Exchange /></Protected>} />
      <Route path="/transactions" element={<Protected><Transactions /></Protected>} />
      <Route path="/customers" element={<Protected><Customers /></Protected>} />
      <Route path="/customers/new" element={<Protected><CustomerNew /></Protected>} />
      <Route path="/customers/:id" element={<Protected><CustomerProfile /></Protected>} />
      <Route path="/cheques" element={<Protected><Cheques /></Protected>} />
      <Route path="/expenses" element={<Protected><Expenses /></Protected>} />
      <Route path="/accounts" element={<Protected><Accounts /></Protected>} />
      <Route path="/currencies" element={<Protected><Currencies /></Protected>} />
      <Route path="/reports" element={<Protected><Reports /></Protected>} />
      <Route path="/settings" element={<Protected><Settings /></Protected>} />
      <Route path="/users" element={<Protected><Users /></Protected>} />
      <Route path="/activity" element={<Protected><Activity /></Protected>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default function App() {
  const [ready, setReady] = useState(false);
  // منوی پیش‌فرض کلیک راست در رابط حذف می‌شود (از صفحهٔ ورود تا همهٔ بخش‌ها).
  // در فیلدهای متنی و متن انتخاب‌شده دست‌نخورده می‌ماند تا کپی/چسباندن و
  // ویرایش داده مختل نشود.
  useEffect(() => {
    const guard = (e: MouseEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (!el || el.closest("[data-allow-context-menu], input, textarea, select, [contenteditable]")) return;
      if (window.getSelection()?.toString().trim()) return;
      e.preventDefault();
    };
    document.addEventListener("contextmenu", guard);
    return () => document.removeEventListener("contextmenu", guard);
  }, []);
  const [progress, setProgress] = useState(t("شروع راه‌اندازی…"));
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [setupPending, setSetupPending] = useState(false);

  // دکمهٔ بازگشت اندروید باید مثل مرورگر در تاریخچهٔ صفحه‌ها عقب برود؛
  // در صفحهٔ اول برنامه بسته می‌شود. بدون این شنونده، Tauri هنگام بازگشت
  // از هر صفحه برنامه را یک‌باره می‌بست.
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    import("@tauri-apps/api/app")
      .then(async ({ onBackButtonPress, exit }) => {
        const stop = await onBackButtonPress(({ canGoBack }) => {
          // اول پنجرهٔ باز (مودال/تقویم/انتخاب) بسته شود، بعد صفحهٔ قبلی.
          if (document.querySelector(".overlay")) {
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
            return;
          }
          const hash = window.location.hash.replace(/^#/, "") || "/";
          if (canGoBack && hash !== "/" && !hash.startsWith("/login")) window.history.back();
          else void exit(0);
        });
        if (disposed) stop.unregister();
        else unlisten = () => { void stop.unregister(); };
      })
      .catch((e) => console.warn("back button handler", e));
    return () => { disposed = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    (async () => {
      try {
        await initDatabase((m) => !cancelled && setProgress(m));
        if (cancelled) return;
        // تب/پنجرهٔ دوم فقط به همان پایگاه داده وصل می‌شود؛ تعمیرات و seed را
        // دوباره اجرا نمی‌کند تا هنگام کار هم‌زمان دو تب قفل ایجاد نشود.
        const secondaryTab = new URLSearchParams(window.location.search).get("sarafi-tab") === "1"
          || isDatabaseReadOnly();
        if (!secondaryTab) {
          // ترمیم یک‌بارهٔ قیدهای افتتاحیه‌ای که در بکاپ قدیمی در استیتمنت نیامده‌اند.
          try { await ensureOpeningBalanceStatements(); } catch (e) { console.warn("opening balance repair", e); }
          if (!cancelled) setProgress("۲۰ — بازسازی قیدهای استیتمنت حواله‌ها، انتقالات، تبادله و چک…");
          try { await ensureTradeStatements(); } catch (e) { console.warn("trade statements repair", e); }
          if (cancelled) return;
          setProgress("۲۵ — آماده‌سازی داده‌های اولیه…");
          await ensureSeed();
          await ensureDefaultAdmin();
          // نصب نمونهٔ تازه: کاربر باید خودش نام کاربری و رمز را تعیین کند.
          // نصب‌های واقعی (demo_seeded=0 یا وارد‌شده) هیچ‌وقت این صفحه را نمی‌بینند.
          const demo = (await getMeta("demo_seeded")) === "1";
          const setupDone = (await getMeta("setup_done")) === "1";
          if (!cancelled) setSetupPending(demo && !setupDone);
        }
        setProgress("۱۰۰ — آماده است");
        if (!cancelled) setReady(true);
      } catch (e: any) {
        console.error(e);
        if (!cancelled) setError(String(e?.message || e));
      }
    })();
    return () => { cancelled = true; };
  }, [attempt]);

  if (!ready) return <Boot progress={progress} error={error} onRetry={() => setAttempt((a) => a + 1)} />;

  return (
    <ToastProvider>
      <AppProvider>
        <BackgroundTasksProvider>
          <HashRouter>
            <Shell setupPending={setupPending} onSetupDone={() => setSetupPending(false)} />
          </HashRouter>
        </BackgroundTasksProvider>
      </AppProvider>
    </ToastProvider>
  );
}
