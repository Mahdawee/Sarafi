import { all, run } from "./database";
import { createJournal, getCompany, type JournalInput } from "./accounting";
import { logActivity, toNum, todaySql, updateRow } from "./util";
import { getSession } from "../state/session";

/**
 * چرخهٔ عمر «مشتریان متفرقه» — فقط با جدول‌ها و ستون‌های موجود Mastersoft.
 *
 * هیچ جدول/ستون تازه‌ای ساخته نمی‌شود؛ پرچم is_temporary و ستون status
 * (active / inactive / archived) همان قرارداد بکاپ Mastersoft را نگه می‌دارند.
 */
export interface TemporaryIdentity {
  firstname?: string | null;
  lastname?: string | null;
  phone?: string | null;
  tazkira?: string | null;
  father_name?: string | null;
  address?: string | null;
  notes?: string | null;
}

export const TEMPORARY_ARCHIVE_DAYS = 60;

const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";

/** رقم‌های فارسی/عربی و هر جداکننده را به رقم لاتین تبدیل می‌کند. */
export function normalizeDigits(value: unknown): string {
  return String(value ?? "")
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
}

/** شمارهٔ تلیفون برای مقایسه؛ 0093/93 را به شکل محلی 0 برمی‌گرداند. */
export function normalizePhone(value: unknown): string {
  let d = normalizeDigits(value).replace(/\D/g, "");
  if (d.startsWith("0093")) d = `0${d.slice(4)}`;
  else if (d.startsWith("93") && d.length === 11) d = `0${d.slice(2)}`;
  return d;
}

export function normalizeTazkira(value: unknown): string {
  return normalizeDigits(value).toUpperCase().replace(/[^0-9A-Z\u0600-\u06FF]/g, "");
}

export function normalizeName(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/\u200c/g, " ")
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function displayName(row: any): string {
  return String(row?.name_full || `${row?.firstname || ""} ${row?.lastname || ""}`).trim() || "مشتری";
}

function identityHint(identity: TemporaryIdentity): string {
  // یادداشت آخرین راهنماست؛ آدرس/نام پدر دقیق‌ترند و اولویت دارند.
  return normalizeName(identity.address || identity.father_name || identity.notes);
}

/** آیا برای یک حساب متفرقه، مشخصهٔ کافی برای جدا نشدن دو نفر وجود دارد؟ */
export function temporaryIdentityError(identity: TemporaryIdentity): string | null {
  const name = normalizeName(`${identity.firstname || ""} ${identity.lastname || ""}`);
  if (!name) return "نام مشتری را وارد کنید";
  if (!normalizePhone(identity.phone) && !normalizeTazkira(identity.tazkira) && !identityHint(identity)) {
    return "برای مشتری متفرقه، تلیفون یا نمبر تذکره را وارد کنید؛ اگر ندارد، آدرس، نام پدر یا یادداشت را حتماً بنویسید";
  }
  return null;
}

/**
 * جستجوی مشتری متفرقهٔ قبلی بر اساس هویت، نه صرفاً نام.
 * اولویت: تذکره (شناسهٔ قوی) ← تلیفون + نام ← نام + آدرس/نام پدر.
 * عمداً دو «محمود» با تلیفون متفاوت را یکی نمی‌کند.
 */
export async function findReusableTemporaryCustomer(identity: TemporaryIdentity): Promise<any | null> {
  const company = await getCompany();
  const phone = normalizePhone(identity.phone);
  const tazkira = normalizeTazkira(identity.tazkira);
  const name = normalizeName(`${identity.firstname || ""} ${identity.lastname || ""}`);
  const hint = identityHint(identity);
  if (!phone && !tazkira && !hint) return null;
  // ابتدا متفرقه‌ها؛ ولی اگر همین شخص از قبل به‌عنوان مشتری دائم ثبت شده
  // باشد هم نباید حساب دوم بگیرد. حساب‌های بانک/صرافی/نمایندگی کنار گذاشته
  // می‌شوند چون تلیفون آن‌ها ممکن است با تلیفون یک مشتری یکی باشد.
  const rows = await all<any>(
    `SELECT * FROM customers
     WHERE COALESCE(built_in,'no')<>'yes'
       AND uid<>?
       AND (is_temporary='yes' OR COALESCE(type,'') NOT IN ('bank','sarafy','branch'))
     ORDER BY id DESC LIMIT 5000`,
    [company.uid]
  );
  const withName = rows.map((r) => ({
    ...r,
    _name: normalizeName(`${r.firstname || ""} ${r.lastname || ""}`),
  }));
  if (tazkira) {
    const hit = withName.find((r) => normalizeTazkira(r.tazkira) === tazkira);
    if (hit) return hit;
  }
  if (phone) {
    // تلیفون کلید عملی است؛ اگر همان شماره برگشت، حتی با تخلص کمی متفاوت،
    // همان حساب باز می‌شود تا برای یک نفر چند حساب ساخته نشود.
    const hit = withName.find((r) => normalizePhone(r.phone) === phone);
    if (hit) return hit;
  }
  if (hint) {
    const hit = withName.find((r) => r._name === name && identityHint(r) === hint);
    if (hit) return hit;
  }
  return null;
}

/** بازگرداندن مشتری متفرقهٔ آرشیوشده به چرخهٔ فعال، بدون ساخت حساب تازه. */
export async function reopenTemporaryCustomer(row: any): Promise<any> {
  if (!row?.uid) return row;
  if (String(row.status || "active") !== "active") {
    const temporary = String(row.is_temporary || "") === "yes";
    await updateRow("customers", row.id, temporary ? { status: "active", is_temporary: "yes" } : { status: "active" });
    return { ...row, status: "active", ...(temporary ? { is_temporary: "yes" } : {}) };
  }
  return row;
}

/**
 * آرشیو خودکار مشتریان متفرقه‌ای که ماندهٔ صفر دارند و ۶۰ روز بی‌حرکت‌اند.
 * حساب و استیتمنت حذف نمی‌شوند؛ فقط از فهرست فعال خارج می‌شوند.
 */
export async function archiveStaleTemporaryCustomers(days = TEMPORARY_ARCHIVE_DAYS): Promise<number> {
  const d = Math.max(1, Math.floor(Number(days) || TEMPORARY_ARCHIVE_DAYS));
  const res = await run(
    `UPDATE customers SET status='archived'
     WHERE is_temporary='yes'
       AND COALESCE(built_in,'no')<>'yes'
       AND COALESCE(status,'active')<>'archived'
       AND (created_at IS NULL OR date(created_at) <= date('now', ?))
       AND NOT EXISTS (
         SELECT 1 FROM statement s
         WHERE s.customer=customers.uid
           AND date(COALESCE(s.statement_date,'')) > date('now', ?)
       )
       AND NOT EXISTS (
         SELECT 1 FROM statement s
         WHERE s.customer=customers.uid
         GROUP BY s.currency
         HAVING ABS(SUM(CAST(s.debit AS REAL))-SUM(CAST(s.credit AS REAL))) > 0.004
       )`,
    [`-${d} day`, `-${d} day`]
  );
  return Number(res?.changes || 0);
}

let lastMaintenance = 0;
/** حداکثر یک بار در دقیقه؛ هنگام باز شدن فهرست مشتریان صدا زده می‌شود. */
export async function runTemporaryCustomerMaintenance(force = false): Promise<number> {
  const now = Date.now();
  if (!force && now - lastMaintenance < 60_000) return 0;
  lastMaintenance = now;
  try { return await archiveStaleTemporaryCustomers(); }
  catch (e) { console.warn("temporary customer maintenance", e); return 0; }
}

/**
 * ادغام دو حساب متفرقه (با تأیید مدیر): ماندهٔ هر ارز با یک سند انتقال عادی
 * به حساب اصلی منتقل می‌شود، حساب تکراری آرشیو می‌گردد و استیتمنت هیچ‌کدام
 * پاک نمی‌شود. همهٔ قیدها در جدول‌های استاندارد Mastersoft باقی می‌مانند.
 */
export async function mergeTemporaryCustomers(targetUid: string, sourceUid: string): Promise<{ moved: number }> {
  if (!targetUid || !sourceUid || targetUid === sourceUid) {
    throw new Error("حساب مبدأ و مقصد باید متفاوت باشند");
  }
  const company = await getCompany();
  if (sourceUid === company.uid || targetUid === company.uid) {
    throw new Error("حساب شرکت را نمی‌توان ادغام کرد");
  }
  const rows = await all<any>(`SELECT * FROM customers WHERE uid IN (?,?)`, [sourceUid, targetUid]);
  const source = rows.find((r) => r.uid === sourceUid);
  const target = rows.find((r) => r.uid === targetUid);
  if (!source || !target) throw new Error("حساب مورد نظر پیدا نشد");
  if (String(source.is_temporary || "") !== "yes") {
    throw new Error("فقط حساب متفرقه را می‌توان به عنوان مبدأ ادغام کرد");
  }
  const balances = await all<any>(
    `SELECT currency, SUM(CAST(debit AS REAL))-SUM(CAST(credit AS REAL)) AS net
     FROM statement WHERE customer=? GROUP BY currency`,
    [sourceUid]
  );
  const sourceName = displayName(source);
  const targetName = displayName(target);
  const description = `انتقال/ادغام حساب متفرقهٔ «${sourceName}» در «${targetName}»`;
  const entries: JournalInput[] = [];
  for (const b of balances) {
    const net = toNum(b.net);
    if (Math.abs(net) <= 0.004) continue;
    const amount = Math.abs(net);
    const from: "debit" | "credit" = net > 0 ? "credit" : "debit";
    const to: "debit" | "credit" = net > 0 ? "debit" : "credit";
    entries.push(
      { date: todaySql(), transType: from, account: sourceUid, currency: String(b.currency), amount, description },
      { date: todaySql(), transType: to, account: targetUid, currency: String(b.currency), amount, description },
    );
  }
  if (entries.length) await createJournal(entries);
  await updateRow("customers", target.id, { status: "active" });
  await updateRow("customers", source.id, { status: "archived" });
  await logActivity("Customers", "Merge", sourceUid, `ادغام در ${targetName}`, getSession() || {});
  return { moved: entries.length / 2 };
}
