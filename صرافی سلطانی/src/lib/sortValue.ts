/**
 * مقایسهٔ امن مقادیر ستون‌ها برای مرتب‌سازی.
 *
 * مبلغ‌ها در SQLite/برخی بکاپ‌ها متن‌اند و ممکن است جداکنندهٔ هزار یا ارقام
 * فارسی داشته باشند. مقایسهٔ رشته‌ای «۱۲۵۴» را قبل از «۱۲۵۳» می‌گذاشت؛
 * اینجا فقط مقادیر عددیِ خالص به عدد تبدیل می‌شوند و بقیه با localeCompare
 * طبیعی (numeric) مقایسه می‌شوند.
 */
function numericValue(v: any): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const raw = String(v ?? "").trim();
  if (!raw) return null;
  if (!/^[+\-−]?[\d۰-۹٠-٩][\d۰-۹٠-٩,٬\s.]*$/.test(raw)) return null;
  const n = Number(
    raw
      .replace(/−/g, "-")
      .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
      .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
      .replace(/[,٬\s]/g, "")
  );
  return Number.isFinite(n) ? n : null;
}

export function compareValues(a: any, b: any): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  const na = numericValue(a);
  const nb = numericValue(b);
  if (na != null && nb != null) return na - nb;
  return String(a).localeCompare(String(b), "fa", { numeric: true, sensitivity: "base" });
}
