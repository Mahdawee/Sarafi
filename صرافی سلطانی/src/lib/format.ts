export function faDigits(input: string | number): string {
  const fa = "۰۱۲۳۴۵۶۷۸۹";
  return String(input).replace(/[0-9]/g, (d) => fa[Number(d)]);
}

let PERSIAN_DIGITS = false;
export function setPersianDigits(on: boolean): void { PERSIAN_DIGITS = on; }
export function persianDigitsEnabled(): boolean { return PERSIAN_DIGITS; }

export function enDigits(input: string): string {
  return String(input)
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    // جداکننده اعشار عربی/فارسی (٫) و علامت منفی یونیکد (−، –، —) به شکل ASCII
    .replace(/\u066b/g, ".")
    .replace(/[\u2212\u2012\u2013\u2014]/g, "-");
}

export function num(v: any): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (v == null || v === "") return 0;
  // جداکننده هزارگان: ویرگول انگلیسی/عربی/فارسی، ٬ و فاصله
  const s = enDigits(String(v)).replace(/[,\s\u066c\u060c]/g, "").replace(/[^\d.+-]/g, "");
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
}

// ساخت Intl.NumberFormat گران است؛ برای هر ترکیب رقم یک نمونه نگه می‌داریم.
const NUMBER_FORMATS = new Map<string, Intl.NumberFormat>();
function numberFormat(min: number, max: number): Intl.NumberFormat {
  const key = `${min}:${max}`;
  let f = NUMBER_FORMATS.get(key);
  if (!f) {
    f = new Intl.NumberFormat("en-US", { minimumFractionDigits: min, maximumFractionDigits: max });
    NUMBER_FORMATS.set(key, f);
  }
  return f;
}

export function fmt(n: any, decimals = 0): string {
  const raw = num(n);
  // Intl برای مقادیر منفیِ بسیار کوچک «-0» می‌سازد؛ در رابط کاربری فقط ۰ نشان داده شود.
  const v = Object.is(raw, -0) || Math.abs(raw) < 1e-9 ? 0 : raw;
  const d = Math.abs(v) >= 1 || v === 0 ? decimals : Math.min(2, decimals || 2);
  const out = numberFormat(d, Math.max(d, 2)).format(v);
  return PERSIAN_DIGITS ? faDigits(out) : out;
}

export function money(n: any, opts: { decimals?: number; sign?: boolean } = {}): string {
  const v = num(n);
  const s = fmt(Math.abs(v), opts.decimals ?? 0);
  if (opts.sign) return v > 0 ? `+${s}` : v < 0 ? `−${s}` : s;
  return v < 0 ? `−${s}` : s;
}

export function pct(n: number): string {
  return `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(1)}٪`;
}

export function compact(n: any): string {
  const v = num(n);
  if (Math.abs(v) >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)} میلیارد`;
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(2)} میلیون`;
  if (Math.abs(v) >= 1000) return `${(v / 1000).toFixed(1)} هزار`;
  return fmt(v);
}

export function initials(name: string): string {
  const parts = (name || "؟").trim().split(/\s+/).filter(Boolean);
  return parts.slice(0, 2).map((p) => p[0]).join("");
}

const PALETTE = ["#0f766e", "#b45309", "#1d4ed8", "#be123c", "#6d28d9", "#047857", "#a16207", "#0e7490"];
export function colorFor(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

/**
 * شماره‌ی بعدی برای حواله‌ها (مثلاً «۱۲۳» → «124»).
 * اگر شماره عددی نباشد، رشته‌ی خالی برمی‌گرداند تا کاربر خودش وارد کند؛
 * قبلاً «NaN» ساخته می‌شد.
 */
export function nextSeqNumber(v: any): string {
  const s = enDigits(String(v ?? "")).trim();
  if (!/^\d+$/.test(s)) return "";
  return String(Number(s) + 1);
}
