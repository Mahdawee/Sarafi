import { setPersianDigits } from "./format";
import { setDisplaySettings, type CalendarKind, type ClockKind } from "./jalali";

export type Accent = "indigo" | "emerald" | "blue" | "rose" | "amber";
export type Density = "comfortable" | "compact";
export type Digits = "latin" | "persian";
export type Theme = "light" | "dark" | "contrast";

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
