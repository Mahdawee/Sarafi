import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

/**
 * حافظهٔ کوتاه‌مدت هر صفحه.
 *
 * مقدارها در sessionStorage نگه داشته می‌شوند؛ یعنی با جابه‌جایی بین صفحه‌ها
 * و حتی رفرش همان تب باقی می‌مانند، ولی با بستن کامل برنامه پاک می‌شوند.
 * فقط وضعیت رابط (فیلتر، جستجو، صفحه، تب و …) را ذخیره کنید، نه ردیف‌های
 * حجیم دیتابیس را.
 */
const PREFIX = "soltani.pageMemory.v1.";
const SCROLL_PREFIX = "soltani.scrollMemory.v1.";

type StorageKind = "session" | "local";

export interface PageMemoryOptions {
  /** session = تا بسته‌شدن برنامه (پیش‌فرض)، local = ماندگار روی دستگاه */
  storage?: StorageKind;
  /** اگر true باشد مقدار ذخیره‌شده نادیده گرفته می‌شود (مثلاً پارامتر URL اولویت دارد) */
  reset?: boolean;
}

function storageOf(kind: StorageKind): Storage | null {
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

function readRaw<T>(storage: Storage | null, key: string, fallback: () => T): T {
  if (!storage) return fallback();
  try {
    const raw = storage.getItem(key);
    if (raw == null) return fallback();
    return JSON.parse(raw) as T;
  } catch {
    return fallback();
  }
}

function writeRaw(storage: Storage | null, key: string, value: unknown) {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    /* حافظه پر است یا دسترسی نداریم؛ صفحه باید بدون حافظه هم کار کند. */
  }
}

/** خواندن مقدار ذخیره‌شده خارج از هوک (برای مقدار اولیهٔ وابسته به پارامتر). */
export function readPageMemory<T>(key: string, fallback: T, options: PageMemoryOptions = {}): T {
  return readRaw(storageOf(options.storage || "session"), PREFIX + key, () => fallback);
}

/** پاک‌کردن حافظهٔ یک صفحه یا همهٔ صفحه‌ها. */
export function clearPageMemory(key?: string) {
  const storage = storageOf("session");
  if (!storage) return;
  try {
    if (key) {
      storage.removeItem(PREFIX + key);
      return;
    }
    for (let i = storage.length - 1; i >= 0; i -= 1) {
      const k = storage.key(i);
      if (k?.startsWith(PREFIX)) storage.removeItem(k);
    }
  } catch {
    /* ignore */
  }
}

/**
 * مثل useState، اما مقدار آخرین بار را برای همین صفحه به یاد می‌آورد.
 * کلید باید پایدار و یکتا باشد؛ مثلاً `journal.q` یا `customer-123.tab`.
 */
export function usePageMemory<T>(
  key: string,
  initial: T | (() => T),
  options: PageMemoryOptions = {},
): [T, Dispatch<SetStateAction<T>>] {
  const storage = storageOf(options.storage || "session");
  const fullKey = PREFIX + key;
  const fallback = () => (typeof initial === "function" ? (initial as () => T)() : initial);
  const [value, setValue] = useState<T>(() => (options.reset ? fallback() : readRaw(storage, fullKey, fallback)));
  const keyRef = useRef(fullKey);
  // برای صفحه‌هایی مثل پروندهٔ مشتری یا دایرکتوری که کلید با id عوض می‌شود.
  if (keyRef.current !== fullKey) {
    keyRef.current = fullKey;
    setValue(options.reset ? fallback() : readRaw(storage, fullKey, fallback));
  }

  // نوشتن در sessionStorage در هر کلید تایپ، synchronous و نسبتاً گران است؛
  // حداکثر هر ۱۲۰ms یک‌بار می‌نویسیم و در unmount آخرین مقدار را flush می‌کنیم.
  const lastWrite = useRef(0);
  const pending = useRef<{ storage: Storage | null; key: string; value: T }>({ storage, key: fullKey, value });
  pending.current = { storage, key: fullKey, value };

  useEffect(() => {
    const wait = 120 - (Date.now() - lastWrite.current);
    if (wait <= 0) {
      writeRaw(storage, fullKey, value);
      lastWrite.current = Date.now();
      return;
    }
    const timer = window.setTimeout(() => {
      writeRaw(storage, fullKey, value);
      lastWrite.current = Date.now();
    }, wait);
    return () => window.clearTimeout(timer);
  }, [storage, fullKey, value]);

  useEffect(() => () => {
    const p = pending.current;
    if (p.storage) writeRaw(p.storage, p.key, p.value);
  }, []);

  return [value, setValue];
}

/* ------------------------------------------------------------------ */
/* حافظهٔ اسکرول مسیرها                                                */
/* ------------------------------------------------------------------ */

function scrollKey(path: string) {
  return SCROLL_PREFIX + path;
}

export function saveScroll(path: string, y: number) {
  writeRaw(storageOf("session"), scrollKey(path), Math.max(0, Math.round(y)));
}

export function readScroll(path: string): number {
  return readRaw(storageOf("session"), scrollKey(path), () => 0);
}

export function clearScrollMemory() {
  const storage = storageOf("session");
  if (!storage) return;
  try {
    for (let i = storage.length - 1; i >= 0; i -= 1) {
      const k = storage.key(i);
      if (k?.startsWith(SCROLL_PREFIX)) storage.removeItem(k);
    }
  } catch {
    /* ignore */
  }
}
