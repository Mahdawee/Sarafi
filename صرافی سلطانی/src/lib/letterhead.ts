import { useEffect, useState } from "react";

export interface Letterhead {
  name: string;
  subtitle: string;
  address: string;
  phone: string;
  email: string;
  footer: string;
  logo: string;
}

const KEY = "soltani.letterhead.v1";

export const DEFAULT_LETTERHEAD: Letterhead = {
  name: "صرافی سلطانی",
  subtitle: "خدمات صرافی، حواله و تبدیل اسعار",
  address: "",
  phone: "",
  email: "",
  footer: "این سند توسط سامانهٔ مدیریت صرافی سلطانی تولید شده است.",
  logo: "",
};

let cache: Letterhead | null = null;
const listeners = new Set<() => void>();

export function getLetterhead(): Letterhead {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(KEY);
    cache = raw ? { ...DEFAULT_LETTERHEAD, ...JSON.parse(raw) } : { ...DEFAULT_LETTERHEAD };
  } catch {
    cache = { ...DEFAULT_LETTERHEAD };
  }
  return cache!;
}

export function saveLetterhead(patch: Partial<Letterhead>): Letterhead {
  const next = { ...getLetterhead(), ...patch };
  cache = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* ignore */ }
  listeners.forEach((fn) => fn());
  return next;
}

export function resetLetterhead(): Letterhead {
  cache = { ...DEFAULT_LETTERHEAD };
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
  listeners.forEach((fn) => fn());
  return cache;
}

export function useLetterhead(): Letterhead {
  const [value, setValue] = useState<Letterhead>(getLetterhead);
  useEffect(() => {
    const fn = () => setValue({ ...getLetterhead() });
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return value;
}
