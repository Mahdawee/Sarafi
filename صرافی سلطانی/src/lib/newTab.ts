/**
 * باز کردن یک مسیر داخلی در تب/پنجرهٔ جداگانه.
 *
 * در وب از تب جدید مرورگر و در نسخهٔ دسکتاپ Tauri از یک WebviewWindow مستقل
 * استفاده می‌شود. دو پنجره به یک پایگاه دادهٔ SQLite وصل‌اند؛ بنابراین باز کردن
 * هم‌زمان چند سند فقط با مسئولیت خود کاربر است. این ماژول هیچ داده‌ای را بین
 * پنجره‌ها کپی نمی‌کند و فقط مسیر را باز می‌کند.
 */
export type OpenTabResult = "opened" | "blocked" | "unsupported";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function isMobileRuntime(): boolean {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
}

/** مسیر نسبیِ سازگار با HashRouter؛ base path برنامه حفظ می‌شود. */
export function tabUrl(to: string): string {
  const route = to.startsWith("/") ? to : `/${to}`;
  // base کامل (origin + base path) حفظ می‌شود؛ در Tauri همین URL معتبر است.
  // نشانهٔ sarafi-tab باعث می‌شود پنجرهٔ دوم تعمیرات سنگین راه‌اندازی را دوباره
  // اجرا نکند و روی پایگاه دادهٔ اصلی قفل ایجاد نشود.
  const base = window.location.href.split("#")[0].split("?")[0] || "/";
  return `${base}?sarafi-tab=1#${route}`;
}

export async function openSectionInNewTab(to: string, title: string): Promise<OpenTabResult> {
  const url = tabUrl(to);

  if (isTauriRuntime()) {
    // در اندروید/iOS هر WebView یک پنجرهٔ مستقل نیست؛ باز کردن نسخهٔ دوم
    // می‌تواند نشست و پایگاه داده را ناسازگار کند.
    if (isMobileRuntime()) return "unsupported";
    try {
      const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      const label = `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      return await new Promise<OpenTabResult>((resolve) => {
        let settled = false;
        const done = (result: OpenTabResult) => {
          if (settled) return;
          settled = true;
          resolve(result);
        };
        try {
          const win = new WebviewWindow(label, {
            url,
            title: `صرافی سلطانی — ${title}`,
            width: 1280,
            height: 860,
            minWidth: 420,
            minHeight: 560,
            center: true,
            focus: true,
          });
          win.once("tauri://created", () => done("opened"));
          win.once("tauri://error", () => done("blocked"));
          // بعضی نسخه‌های Tauri رویداد created را با تأخیر می‌فرستند؛
          // عدم دریافت خطا در این بازه به معنی باز شدن پنجره است.
          window.setTimeout(() => done("opened"), 1400);
        } catch {
          done("blocked");
        }
      });
    } catch {
      return "blocked";
    }
  }

  try {
    const tab = window.open(url, "_blank");
    if (tab) tab.opener = null;
    return tab ? "opened" : "blocked";
  } catch {
    return "blocked";
  }
}
