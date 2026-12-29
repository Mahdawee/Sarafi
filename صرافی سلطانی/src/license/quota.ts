import { getMeta, isTauri, scalar } from "../db/database";
import { invoke } from "@tauri-apps/api/core";
import {
  currentDeviceCode,
  ownerStoredPayload,
  storedLicenseText,
  verifyLicense,
} from "./license";

/**
 * سقف‌های نسخهٔ رایگان (بدون لایسنس) — راهنمای محصول:
 * ۵ مشتری، ۵۰ حوالهٔ ارسالی، ۵۰ حوالهٔ دریافتی، ۵۰ سند جمع/بنام (ژورنال)،
 * ۵۰ انتقال و ۵۰ چک. با فعال شدن لایسنس (توکن امضاشده یا کد owner) همهٔ
 * سقف‌ها برداشته می‌شوند.
 *
 * اعمال سقف در لایهٔ داده (همین ماژول + فراخوانی از مسیرهای ثبت) برای
 * مرورگر انجام می‌شود؛ در نسخهٔ دسکتاپ/موبایل، گیت نهایی در لایهٔ Rust
 * (db_gate.rs) است و دسترسی مستقیم SQL از وب‌ویو بسته شده است.
 */
export const FREE_LIMITS = {
  customers: 5,
  sent: 50,
  received: 50,
  journal: 50,
  transactions: 50,
  cheques: 50,
} as const;

export type QuotaKind = keyof typeof FREE_LIMITS;

const QUOTA_TABLE: Record<QuotaKind, string> = {
  customers: "customers",
  sent: "sent_hawala",
  received: "recieved_hawala", // نام جدول در اسکیما (با این املا)
  journal: "journal",
  transactions: "transactions",
  cheques: "cheques",
};

const QUOTA_LABEL: Record<QuotaKind, string> = {
  customers: "مشتری",
  sent: "حواله ارسالی",
  received: "حواله دریافتی",
  journal: "سند جمع/بنام",
  transactions: "انتقال",
  cheques: "چک",
};

/**
 * آیا محدودیتی اعمال نمی‌شود؟ کد owner (نصب خود صاحب) یا توکن لایسنس
 * معتبرِ امضاشده روی همین دستگاه → بدون سقف.
 */
export async function isUnlimited(): Promise<boolean> {
  // دسکتاپ/موبایل: وضعیت فعال‌سازی از فایل لایهٔ Rust می‌آید (همیشه دوباره
  // راستی‌آزمایی می‌شود؛ فایل دستکاری‌شده به ضرر مهاجم است).
  if (isTauri()) {
    try {
      const st = await invoke<{ licensed: boolean }>("activation_status");
      return !!st.licensed;
    } catch {
      return false; // امنیت‌محور: در صورت خطا، سقف اعمال می‌شود
    }
  }
  try {
    if (ownerStoredPayload()) return true;
    const stored = storedLicenseText();
    if (!stored) return false;
    const code = await currentDeviceCode();
    const res = await verifyLicense(stored, code);
    return res.ok;
  } catch {
    return false;
  }
}

/** ردیف‌های دادهٔ نمونه (demo) که هنگام ساخت پایگاه‌داده کاشته شده‌اند. */
async function demoIds(table: string): Promise<number[]> {
  try {
    const raw = await getMeta("demo_rows");
    if (!raw) return [];
    const all = JSON.parse(raw) as Record<string, number[]>;
    return Array.isArray(all?.[table]) ? all[table] : [];
  } catch {
    return [];
  }
}

/**
 * شمار ردیف‌های واقعیِ مشمول سقف: دادهٔ نمونه و حساب‌های سیستمی (built_in)
 * جزو مصرف حساب نمی‌شوند تا نصب تازه بتواند کار کند.
 */
export async function quotaUsed(kind: QuotaKind): Promise<number> {
  const table = QUOTA_TABLE[kind];
  const ids = await demoIds(table);
  let sql = `SELECT COUNT(*) AS n FROM "${table}" WHERE 1=1`;
  const params: (string | number)[] = [];
  if (kind === "customers") sql += ` AND COALESCE(built_in,'no')<>'yes'`;
  if (ids.length) {
    sql += ` AND id NOT IN (${ids.map(() => "?").join(",")})`;
    params.push(...ids);
  }
  const n = await scalar<number>(sql, params);
  return Number(n || 0);
}

export interface QuotaStatus {
  kind: QuotaKind;
  label: string;
  used: number;
  limit: number;
  unlimited: boolean;
}

/** وضعیت همهٔ سقف‌ها برای نمایش در تنظیمات. */
export async function quotaStatus(): Promise<QuotaStatus[]> {
  const unlimited = await isUnlimited();
  const out: QuotaStatus[] = [];
  for (const kind of Object.keys(FREE_LIMITS) as QuotaKind[]) {
    out.push({
      kind,
      label: QUOTA_LABEL[kind],
      used: await quotaUsed(kind),
      limit: FREE_LIMITS[kind],
      unlimited,
    });
  }
  return out;
}

/** پرتاب خطا وقتی با نسخهٔ رایگان از سقف رد شویم (مسیرهای ثبت رکورد). */
export async function assertQuota(kind: QuotaKind, add = 1): Promise<void> {
  if (await isUnlimited()) return;
  const limit = FREE_LIMITS[kind];
  const used = await quotaUsed(kind);
  if (used + add > limit) {
    throw new Error(
      `سقف نسخهٔ آزمایشی برای «${QUOTA_LABEL[kind]}» تمام شد (${limit} مورد). ` +
        `برای ادامه، لایسنس را از تنظیمات → سیستم → لایسنس فعال کنید.`
    );
  }
}
