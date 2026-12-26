import { useEffect, useState } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, RotateCw } from "lucide-react";
import { Confirm } from "./ui";
import { useI18n } from "../i18n/runtime";

function historyIndex(): number {
  const idx = Number((window.history.state as any)?.idx);
  return Number.isFinite(idx) ? idx : 0;
}

/**
 * کنترل‌های ناوبری شبیه مرورگر برای نسخهٔ دسکتاپ/وب.
 *
 * React Router در history.state یک idx نگه می‌دارد؛ همان را می‌خوانیم تا
 * دکمه‌ها دقیقاً مثل back/forward مرورگر عمل کنند و در ابتدای تاریخچه غیرفعال
 * باشند. «جلو» تا زمانی فعال می‌ماند که کاربر با back عقب رفته و هنوز مسیر
 * جدیدی push نکرده باشد.
 */
/**
 * پرش بین بالا و پایین صفحه؛ کنار دکمه‌های ناوبری قرار دارد و در همهٔ صفحات
 * (از جمله گوشی) کار می‌کند.
 */
function ScrollJumpButton() {
  const [atBottom, setAtBottom] = useState(false);
  useEffect(() => {
    const onScroll = () => {
      const d = document.scrollingElement || document.documentElement;
      setAtBottom(d.scrollTop + window.innerHeight >= d.scrollHeight - 90);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    onScroll();
    return () => { window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", onScroll); };
  }, []);
  function jump() {
    const d = document.scrollingElement || document.documentElement;
    window.scrollTo({ top: atBottom ? 0 : d.scrollHeight, behavior: "smooth" });
  }
  const label = atBottom ? "رفتن به بالای صفحه" : "رفتن به پایین صفحه";
  return (
    <button type="button" className="history-btn history-scroll" onClick={jump}
      title={label} aria-label={label}>
      {atBottom ? <ArrowUp /> : <ArrowDown />}
    </button>
  );
}

export function HistoryControls() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const [idx, setIdx] = useState(historyIndex);
  const [maxIdx, setMaxIdx] = useState(historyIndex);
  const [askReload, setAskReload] = useState(false);

  useEffect(() => {
    const next = historyIndex();
    setIdx(next);
    if (navigationType === "PUSH") {
      // ناوبری جدید، تاریخچهٔ جلو را قطع می‌کند.
      setMaxIdx(next);
    } else {
      setMaxIdx((m) => Math.max(m, next));
    }
  }, [location.key, navigationType]);

  const canBack = idx > 0;
  const canForward = idx < maxIdx;

  // میان‌بر مرورگری؛ در فیلدهای متنی دست‌نخورده می‌ماند تا جابه‌جایی واژه
  // با Alt+فلش خراب نشود.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest("input, textarea, select, [contenteditable]")) return;
      if (e.key === "ArrowLeft" && canBack) { e.preventDefault(); navigate(-1); }
      else if (e.key === "ArrowRight" && canForward) { e.preventDefault(); navigate(1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canBack, canForward, navigate]);

  function reloadNow() {
    window.location.reload();
  }

  function requestReload() {
    // اگر مودال/فرم بازی باز است، تازه‌سازی می‌تواند تغییرات ذخیره‌نشده را
    // از بین ببرد؛ اول تأیید می‌گیریم. تقویم و منوهای شناور overlay نیستند.
    if (document.querySelector(".overlay")) setAskReload(true);
    else reloadNow();
  }

  return (
    <>
      <div className="topbar-history" role="group" aria-label={t("ناوبری صفحه")}>
        <button type="button" className="icon-btn history-btn history-back" disabled={!canBack}
          onClick={() => navigate(-1)} aria-label={t("بازگشت به صفحهٔ قبلی")} title={`${t("بازگشت به صفحهٔ قبلی")} (Alt + ←)`}>
          <ArrowLeft />
        </button>
        <button type="button" className="icon-btn history-btn history-forward" disabled={!canForward}
          onClick={() => navigate(1)} aria-label={t("رفتن به صفحهٔ بعدی")} title={`${t("رفتن به صفحهٔ بعدی")} (Alt + →)`}>
          <ArrowRight />
        </button>
        <button type="button" className="icon-btn history-btn history-reload"
          onClick={requestReload} aria-label={t("تازه‌سازی")} title={`${t("تازه‌سازی")} (F5)`}>
          <RotateCw />
        </button>
        <ScrollJumpButton />
      </div>
      <Confirm
        open={askReload}
        onClose={() => setAskReload(false)}
        onConfirm={reloadNow}
        title={t("تازه‌سازی صفحه")}
        text={t("تغییرات ذخیره‌نشده ممکن است از دست بروند. آیا صفحه تازه‌سازی شود؟")}
        danger={false}
        confirmText={t("تازه‌سازی")}
      />
    </>
  );
}
