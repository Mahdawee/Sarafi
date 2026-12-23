/**
 * جستجوی یکدست برای همهٔ صفحه‌ها.
 *
 * مشکل قبلی این بود که هر صفحه فقط دو-سه ستون متنی را با LIKE می‌گشت؛
 * مبلغ‌ها، شماره‌ها، تاریخ‌ها و بعضی نام‌های ذخیره‌شده در ردیف پیدا نمی‌شدند.
 * این ماژول همان جستجو را برای متن و عدد آماده می‌کند:
 *   • ارقام فارسی/عربی را به لاتین برمی‌گرداند؛
 *   • جداکنندهٔ هزارگان، فاصله و ویرگول را در طرف جستجو و ستون نادیده می‌گیرد؛
 *   • % و _ را به‌عنوان متن معمولی جستجو می‌کند، نه wildcard؛
 *   • برای هر ستون هم متن خام و هم متن فشرده (بدون جداکننده) را مقایسه می‌کند.
 *
 * در SQL، ستون‌ها باید نام ستون یا عبارت معتبر همان کوئری باشند (مثلاً `h.send_amount`).
 * اگر کاربر تاریخ شمسیِ نمایش‌داده‌شده را بنویسد، معادل میلادی آن هم جستجو می‌شود.
 */
import { jalaliToGregorian } from "./jalali";

export interface PreparedSearch {
  /** متن تازه‌سازی‌شده با ارقام لاتین */
  raw: string;
  /** متن بدون ویرگول/فاصله/جداکنندهٔ هزارگان */
  compact: string;
  numeric: boolean;
  /** معادل میلادی تاریخ کامل شمسی یا میلادی، برای ستون‌های ISO */
  dateIso?: string;
  /** عدد با صفرهای اعشاری حذف‌شده (۱۰۰٫۰۰ → 100) */
  numericText?: string;
}

const DIGIT_MAP: Record<string, string> = {
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
};

const SEPARATORS = /[\s,،٬\u00A0]/g;

export function normalizeSearchText(value: unknown): string {
  return String(value ?? "")
    .replace(/[۰-۹٠-٩]/g, (ch) => DIGIT_MAP[ch] || ch)
    .replace(/٫/g, ".");
}

export function compactSearchText(value: unknown): string {
  return normalizeSearchText(value).replace(SEPARATORS, "");
}

function numericForSearch(compact: string): string | undefined {
  if (!/^-?\d+(?:\.\d+)?$/.test(compact)) return undefined;
  const [rawInt, frac = ""] = compact.split(".");
  const int = rawInt.replace(/^(-?)0+(?=\d)/, "$1");
  const trimmed = frac.replace(/0+$/, "");
  return trimmed ? `${int}.${trimmed}` : int;
}

function isoDateForSearch(raw: string): string | undefined {
  // تاریخ کامل؛ اگر ساعت هم همراه باشد بخش تاریخ را برمی‌داریم.
  const m = raw.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})(?:[ T].*)?$/);
  if (!m) return undefined;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!month || month > 12 || !day || day > 31) return undefined;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (year >= 1700) return `${year}-${pad(month)}-${pad(day)}`;
  if (year >= 1200 && year <= 1600) {
    const g = jalaliToGregorian(year, month, day);
    return `${g.gy}-${pad(g.gm)}-${pad(g.gd)}`;
  }
  return undefined;
}

export function prepareSearch(query: string | null | undefined): PreparedSearch | null {
  const raw = normalizeSearchText(query).trim();
  if (!raw) return null;
  const compact = raw.replace(SEPARATORS, "");
  return {
    raw,
    compact,
    numeric: /^-?\d+(?:\.\d+)?$/.test(compact),
    dateIso: isoDateForSearch(raw),
    numericText: numericForSearch(compact),
  };
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function compactSql(expr: string): string {
  // هم جداکنندهٔ لاتین و هم ویرگول فارسی/عربی؛ فاصله و NBSP.
  return `REPLACE(REPLACE(REPLACE(REPLACE(${expr}, ',', ''), ' ', ''), '٬', ''), '،', '')`;
}

/**
 * شرط SQL جستجو را می‌سازد و پارامترهایش را به `params` اضافه می‌کند.
 * اگر جستجو خالی باشد `null` برمی‌گرداند.
 */
export function searchSql(columns: string[], query: string | null | undefined, params: any[]): string | null {
  const prepared = prepareSearch(query);
  if (!prepared) return null;
  const terms: string[] = [prepared.raw];
  if (prepared.compact && prepared.compact !== prepared.raw) terms.push(prepared.compact);
  if (prepared.dateIso && !terms.includes(prepared.dateIso)) terms.push(prepared.dateIso);
  if (prepared.numericText && !terms.includes(prepared.numericText)) terms.push(prepared.numericText);
  const parts: string[] = [];
  for (const column of columns) {
    const expr = `CAST(${column} AS TEXT)`;
    for (const term of terms) {
      parts.push(`${expr} LIKE ? ESCAPE '\\'`);
      params.push(`%${escapeLike(term)}%`);
    }
    if (prepared.compact) {
      parts.push(`${compactSql(expr)} LIKE ? ESCAPE '\\'`);
      params.push(`%${escapeLike(prepared.compact)}%`);
    }
  }
  return parts.length ? `(${parts.join(" OR ")})` : null;
}

/** جستجوی سمت کلاینت؛ برای فهرست‌هایی که همهٔ ردیف‌ها از قبل بارگذاری شده‌اند. */
export function matchesSearch(values: unknown[], query: string | null | undefined): boolean {
  const prepared = prepareSearch(query);
  if (!prepared) return true;
  const needles = [prepared.raw.toLowerCase()];
  if (prepared.dateIso) needles.push(prepared.dateIso.toLowerCase());
  if (prepared.numericText) needles.push(prepared.numericText.toLowerCase());
  const compactNeedle = prepared.compact.toLowerCase();
  for (const value of values) {
    const text = normalizeSearchText(value).toLowerCase();
    if (needles.some((n) => text.includes(n))) return true;
    if (compactNeedle && text.replace(SEPARATORS, "").includes(compactNeedle)) return true;
  }
  return false;
}
