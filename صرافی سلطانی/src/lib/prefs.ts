import { setPersianDigits } from "./format";
import { setDisplaySettings, type CalendarKind, type ClockKind } from "./jalali";

export type Accent = "indigo" | "emerald" | "blue" | "rose" | "amber";
export type Density = "comfortable" | "compact";
export type Digits = "latin" | "persian";
export type Theme = "light" | "dark" | "contrast";

export type RoznamchaFilter = "all" | "journal" | "hawala" | "exchange" | "transfer" | "expense" | "cheque";
export type CalendarPref = CalendarKind;
export type ClockPref = ClockKind;

export interface Prefs {
  theme: Theme;
  accent: Accent;
  density: Density;
  digits: Digits;
  defaultCurrency: string;
  calendar: CalendarPref;
  clock: ClockPref;
  timezone: string;
  zoom: number;
  roznamchaFilter: RoznamchaFilter;
}

const KEY = "soltani.prefs.v1";

export const DEFAULT_PREFS: Prefs = {
  theme: "light",
  accent: "indigo",
  density: "comfortable",
  digits: "latin",
  defaultCurrency: "",
  calendar: "jalali",
  clock: "24",
  timezone: "Asia/Kabul",
  zoom: 100,
  roznamchaFilter: "all",
};

export function getPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const p = JSON.parse(raw);
    const merged = { ...DEFAULT_PREFS, ...p } as Prefs;
    if (!["light", "dark", "contrast"].includes(merged.theme)) merged.theme = "light";
    if (!["jalali", "gregorian", "hijri"].includes(merged.calendar)) merged.calendar = "jalali";
    if (merged.clock !== "12" && merged.clock !== "24") merged.clock = "24";
    if (!merged.timezone) merged.timezone = "Asia/Kabul";
    merged.zoom = Math.min(150, Math.max(60, Number(merged.zoom) || 100));
    if (!["all", "journal", "hawala", "exchange", "transfer", "expense", "cheque"].includes(merged.roznamchaFilter)) merged.roznamchaFilter = "all";
    return merged;
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePrefs(patch: Partial<Prefs>): Prefs {
  const next = { ...getPrefs(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* ignore */ }
  applyPrefs(next);
  return next;
}

export function applyPrefs(prefs: Prefs = getPrefs()): void {
  const root = document.documentElement;
  applyZoom(prefs.zoom);
  root.dataset.theme = prefs.theme;
  root.dataset.accent = prefs.accent;
  root.dataset.density = prefs.density;
  root.dataset.digits = prefs.digits;
  root.dataset.calendar = prefs.calendar;
  root.dataset.clock = prefs.clock;
  setPersianDigits(prefs.digits === "persian");
  setDisplaySettings({ calendar: prefs.calendar, clock: prefs.clock, timezone: prefs.timezone });
  try {
    document.querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", prefs.theme === "light" ? "#f5f5f2" : "#0f1217");
  } catch { /* ignore */ }
}

/** ارز پیش‌فرض فرم‌ها: انتخاب کاربر، وگرنه ارز اصلی (is_high) */
export function preferredCurrency(currencies: any[]): string {
  const p = getPrefs().defaultCurrency;
  if (p && currencies.some((c) => c.uid === p)) return p;
  return currencies.find((c) => c.is_high)?.uid || currencies[0]?.uid || "";
}


/* ------------------------------------------------------------------ */
/* بزرگ‌نمایی سراسری (مثل Ctrl + چرخ ماوس در Chrome)                  */
/* ------------------------------------------------------------------ */

export const ZOOM_MIN = 60;
export const ZOOM_MAX = 150;
const ZOOM_STEP = 5;

export function clampZoom(z: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z)));
}

export function currentZoom(): number {
  return clampZoom(getPrefs().zoom);
}

/** در دسکتاپ از zoom واقعی WebView استفاده می‌کنیم تا مکان‌نمای پاپ‌آپ‌ها هم درست بماند. */
export function applyZoom(percent: number = 100): void {
  const z = clampZoom(percent);
  if (typeof window === "undefined") return;
  const tauri = "__TAURI_INTERNALS__" in window || "__TAURI__" in window;
  if (tauri) {
    import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) => getCurrentWebview().setZoom(z / 100))
      .catch(() => { /* نسخه‌های قدیمی وب‌ویو */ });
  } else {
    (document.documentElement.style as any).zoom = z === 100 ? "" : String(z / 100);
  }
  window.dispatchEvent(new CustomEvent("soltani:zoom", { detail: z }));
}

export function setZoom(percent: number): number {
  const z = savePrefs({ zoom: clampZoom(percent) }).zoom;
  applyZoom(z);
  return z;
}

export function stepZoom(delta: number): number {
  return setZoom(currentZoom() + delta);
}

/** Ctrl + چرخ ماوس و Ctrl + / - / 0 — یک‌بار در شروع برنامه صدا زده می‌شود. */
export function bindZoomGestures(): () => void {
  if (typeof window === "undefined") return () => {};
  const wheel = (e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    stepZoom(e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP);
  };
  const key = (e: KeyboardEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    if (e.key === "+" || e.key === "=") { e.preventDefault(); stepZoom(ZOOM_STEP); }
    else if (e.key === "-" || e.key === "_") { e.preventDefault(); stepZoom(-ZOOM_STEP); }
    else if (e.key === "0") { e.preventDefault(); setZoom(100); }
  };
  window.addEventListener("wheel", wheel, { passive: false });
  window.addEventListener("keydown", key);
  return () => {
    window.removeEventListener("wheel", wheel);
    window.removeEventListener("keydown", key);
  };
}
