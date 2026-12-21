import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { readScroll, saveScroll } from "../lib/pageMemory";

/**
 * هر مسیر اسکرول خودش را به یاد می‌آورد؛ هنگام برگشت به صفحه، همان نقطه
 * بازگردانده می‌شود. این کار مستقل از حافظهٔ فیلترها انجام می‌شود.
 */
export function RouteMemory() {
  const { pathname, search } = useLocation();
  const key = `${pathname}${search}`;

  useEffect(() => {
    const save = () => saveScroll(key, window.scrollY || document.documentElement.scrollTop || 0);
    const y = readScroll(key);
    const restore = () => {
      document.documentElement.scrollTop = y;
      document.body.scrollTop = y;
    };
    // صفحه‌های lazy ممکن است کمی دیرتر ارتفاع بگیرند؛ دو بار تلاش می‌کنیم.
    const raf = requestAnimationFrame(restore);
    const t1 = window.setTimeout(restore, 120);
    const t2 = window.setTimeout(restore, 420);
    window.addEventListener("scroll", save, { passive: true });
    return () => {
      save();
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener("scroll", save);
    };
  }, [key]);

  return null;
}
