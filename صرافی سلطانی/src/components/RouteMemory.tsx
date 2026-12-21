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
    const y = readScroll(key);
    let lastSaved = y;
    const currentY = () => window.scrollY || document.documentElement.scrollTop || 0;
    const saveNow = () => {
      const next = currentY();
      if (Math.abs(next - lastSaved) < 1) return;
      lastSaved = next;
      saveScroll(key, next);
    };
    // ذخیره در هر رویداد اسکرول با JSON/JS synchronous storage گران است؛
    // حداکثر یک‌بار در هر فریم و فقط وقتی موقعیت واقعاً عوض شده باشد.
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; saveNow(); });
    };
    const restore = () => {
      document.documentElement.scrollTop = y;
      document.body.scrollTop = y;
    };
    // صفحه‌های lazy ممکن است کمی دیرتر ارتفاع بگیرند؛ دو بار تلاش می‌کنیم.
    const raf = requestAnimationFrame(restore);
    const t1 = window.setTimeout(restore, 120);
    const t2 = window.setTimeout(restore, 420);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      saveNow();
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener("scroll", onScroll);
    };
  }, [key]);

  return null;
}
