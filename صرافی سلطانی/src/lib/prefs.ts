import { setPersianDigits } from "./format";

export type Accent = "indigo" | "emerald" | "blue" | "rose" | "amber";
export type Density = "comfortable" | "compact";
export type Digits = "latin" | "persian";

export interface Prefs {
  accent: Accent;
  density: Density;
  digits: Digits;
  defaultCurrency: string;
}

const KEY = "soltani.prefs.v1";

export const DEFAULT_PREFS: Prefs = {
  accent: "indigo",
  density: "comfortable",
  digits: "latin",
  defaultCurrency: "",
};

export function getPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const p = JSON.parse(raw);
    return { ...DEFAULT_PREFS, ...p };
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
  root.dataset.accent = prefs.accent;
  root.dataset.density = prefs.density;
  root.dataset.digits = prefs.digits;
  setPersianDigits(prefs.digits === "persian");
}

/** ارز پیش‌فرض فرم‌ها: انتخاب کاربر، وگرنه ارز اصلی (is_high) */
export function preferredCurrency(currencies: any[]): string {
  const p = getPrefs().defaultCurrency;
  if (p && currencies.some((c) => c.uid === p)) return p;
  return currencies.find((c) => c.is_high)?.uid || currencies[0]?.uid || "";
}
