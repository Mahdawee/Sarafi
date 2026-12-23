import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { all, first } from "../db/database";
import { clearCompanyCache, clearCurrencyCache, clearCustomerNameCache, currencies as loadCurrencies, getCompany } from "../db/accounting";
import { getSession, type SessionUser } from "./session";
import { sortCurrencies } from "../lib/prefs";

interface AppState {
  user: SessionUser | null;
  company: { uid: string; name: string; branchId: string };
  currencies: any[];
  branchName: string;
  branchId: string;
  revision: number;
  refresh: () => void;
  setUser: (u: SessionUser | null) => void;
}

const Ctx = createContext<AppState | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [user, setUserState] = useState<SessionUser | null>(getSession());
  const [company, setCompany] = useState({ uid: "", name: "حساب شرکت", branchId: "" });
  const [currencies, setCurrencies] = useState<any[]>([]);
  const [branchName, setBranchName] = useState("شعبهٔ مرکزی");
  const [branchId, setBranchId] = useState("");
  const [revision, setRevision] = useState(0);
  // هر تب/پنجره یک شناسه دارد تا پیام خودش را دوباره پردازش نکند.
  const tabIdRef = useRef(`tab-${Math.random().toString(36).slice(2)}`);
  const channelRef = useRef<BroadcastChannel | null>(null);

  /**
   * اگر برنامه در دو تب باز باشد، پس از هر ذخیرهٔ موفق به تب‌های دیگر اطلاع
   * می‌دهیم تا کش و فهرست‌ها را تازه کنند. این کار جایگزین تازه‌سازی دستی
   * نیست، ولی از نمایش دادهٔ کهنه تا حد امکان جلوگیری می‌کند.
   */
  // ورود/خروج در یک تب، وضعیت کاربر در تب دیگر را هم هماهنگ می‌کند.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === "soltani.session.v1") setUserState(getSession());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    let ch: BroadcastChannel | null = null;
    try {
      ch = new BroadcastChannel("soltani.app.data.v1");
      // در محیط تست/Node این کانال نباید مانع پایان فرایند شود.
      (ch as any).unref?.();
      ch.onmessage = (event) => {
        if (!event.data || event.data.source === tabIdRef.current) return;
        invalidateCustomerPicker();
        clearCustomerNameCache();
        setRevision((r) => r + 1);
      };
      channelRef.current = ch;
    } catch { /* محیط بدون BroadcastChannel */ }
    return () => {
      channelRef.current = null;
      try { ch?.close(); } catch { /* noop */ }
    };
  }, []);

  const load = useCallback(async () => {
    try {
      clearCompanyCache();
      clearCurrencyCache();
      clearCustomerNameCache();
      const c = await getCompany();
      setCompany(c);
      setCurrencies(sortCurrencies(await loadCurrencies()));
      const b = await first<any>(`SELECT uid, name FROM branches ORDER BY central DESC, id LIMIT 1`);
      if (b) { setBranchName(String(b.name || "شعبهٔ مرکزی")); setBranchId(String(b.uid || "")); }
    } catch (e) { console.error(e); }
  }, []);

  useEffect(() => { load(); }, [load, revision]);

  const refresh = useCallback(() => {
    // هر تغییر داده باید فهرست و نام مشتریان کش‌شده را باطل کند.
    invalidateCustomerPicker();
    clearCustomerNameCache();
    setRevision((r) => r + 1);
    try {
      channelRef.current?.postMessage({ source: tabIdRef.current, at: Date.now() });
    } catch { /* noop */ }
  }, []);
  const setUser = useCallback((u: SessionUser | null) => setUserState(u), []);

  return (
    <Ctx.Provider value={{ user, company, currencies, branchName, branchId, revision, refresh, setUser }}>
      {children}
    </Ctx.Provider>
  );
}

export function useApp(): AppState {
  const c = useContext(Ctx);
  if (!c) throw new Error("AppProvider missing");
  return c;
}

/** کش کوتاه‌مدت فهرست مشتریان؛ با هر refresh باطل می‌شود تا داده کهنه نمایش داده نشود. */
let pickerCache: { rows: any[]; limit: number } | null = null;
// Layout و صفحهٔ جاری تقریباً هم‌زمان همین فهرست را می‌خواهند؛ بدون این
// وعدهٔ مشترک، دو کوئری کامل و دو map سنگین هم‌زمان اجرا می‌شد.
let pickerPending: { limit: number; promise: Promise<any[]> } | null = null;
let pickerGeneration = 0;

const UNLIMITED = Number.MAX_SAFE_INTEGER;

export function invalidateCustomerPicker(): void {
  pickerCache = null;
  pickerPending = null;
  pickerGeneration += 1;
}

/** مشتری‌ها برای انتخاب‌گرها */
export async function loadCustomersForPicker(limit = 100000): Promise<any[]> {
  if (pickerCache && pickerCache.limit >= limit) {
    return limit >= pickerCache.rows.length ? pickerCache.rows : pickerCache.rows.slice(0, limit);
  }
  if (pickerPending && pickerPending.limit >= limit) {
    const pendingRows = await pickerPending.promise;
    return limit >= pendingRows.length ? pendingRows : pendingRows.slice(0, limit);
  }

  const generation = pickerGeneration;
  const request = (async () => {
    const rows = await all<any>(
      `SELECT uid, firstname, lastname, phone, whatsapp, account, type, is_temporary, status,
              is_safe_equalance, built_in,
              TRIM(COALESCE(firstname,'') || ' ' || COALESCE(lastname,'')) AS name_full
       FROM customers
       WHERE COALESCE(status,'active')<>'archived'
       ORDER BY CASE WHEN account GLOB '[0-9]*' THEN CAST(account AS INTEGER) ELSE 2147483647 END,
                account COLLATE NOCASE, id
       LIMIT ?`,
      [limit]
    );
    const typeLabel: Record<string, string> = {
      general: "مشتری", customer: "مشتری", bank: "بانک", sarafi: "صرافی", sarafy: "صرافی",
      branch: "نمایندگی حواله‌جات", rep: "نمایندگی حواله‌جات", employee: "کارمند", expense: "مصرف", company: "شرکت",
    };
    const mapped = rows.map((r) => ({
      ...r,
      name_full: r.name_full || "(بی‌نام)",
      type_label: r.built_in === "yes" ? "حساب سیستمی" : typeLabel[r.type] || r.type || "مشتری",
    }));
    // فهرست‌های خیلی بزرگ را نگه نمی‌داریم تا حافظه مصرفی بالا نرود.
    if (generation === pickerGeneration && mapped.length <= 5000) {
      // اگر کمتر از limit برگشت، یعنی همین تعداد کل مشتری است؛ دیگر لازم
      // نیست برای limit بزرگ‌تر دوباره کوئری بزنیم.
      pickerCache = { rows: mapped, limit: mapped.length < limit ? UNLIMITED : limit };
    }
    return mapped;
  })();
  pickerPending = { limit, promise: request };
  try {
    return await request;
  } finally {
    if (pickerPending?.promise === request) pickerPending = null;
  }
}
