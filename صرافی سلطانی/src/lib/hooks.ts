import { useCallback, useEffect, useState } from "react";
import { getPrefs, savePrefs } from "./prefs";
import { balancesByCurrency, type CurrencyBalance } from "../db/queries";

export function useAsync<T>(fn: () => Promise<T>, deps: any[] = [], opts: { enabled?: boolean } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (opts.enabled === false) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    setError(null);
    fn()
      .then((r) => { if (!cancelled) setData(r); })
      .catch((e) => { if (!cancelled) setError(String(e?.message || e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data, loading, error, reload, setData };
}

/** بیلانس یک حساب را به تفکیک ارز می‌گیرد؛ برای نمایش زندهٔ موجودی در فرم‌ها. */
export function useCustomerBalances(customer?: string | null, revision?: number) {
  return useAsync<CurrencyBalance[]>(
    () => customer ? balancesByCurrency({ customer }) : Promise.resolve([]),
    [customer, revision],
    { enabled: !!customer }
  );
}

export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function useMedia(query: string): boolean {
  const [m, setM] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const fn = () => setM(mq.matches);
    mq.addEventListener("change", fn);
    return () => mq.removeEventListener("change", fn);
  }, [query]);
  return m;
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

/** تعداد سطرهای پیش‌فرض همهٔ جدول‌ها — ۱۰۰ و قابل تغییر از خود جدول */
export function useTablePageSize(): [number, (n: number) => void] {
  const [size, setSize] = useState(() => Number(getPrefs().tablePageSize) || 100);
  const update = useCallback((n: number) => {
    const next = [10, 20, 50, 100, 200].includes(Number(n)) ? Number(n) : 100;
    setSize(next);
    savePrefs({ tablePageSize: next });
  }, []);
  return [size, update];
}
