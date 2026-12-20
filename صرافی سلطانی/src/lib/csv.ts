import { saveBlob } from "../db/export";
import { getLetterhead } from "./letterhead";
import { todayDisplayTime } from "./jalali";

export type CsvColumn<T = any> = { key: string; title: string; value?: (row: T) => any };

function cell(v: any): string {
  if (v === null || v === undefined) return "";
  const raw = String(v);
  // جلوگیری از اجرای فرمول هنگام باز کردن CSV در Excel
  const s = /^[=+@]/.test(raw) || /^-\D/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv<T>(columns: CsvColumn<T>[], rows: T[]): string {
  const head = columns.map((c) => cell(c.title)).join(",");
  const body = rows.map((r) => columns.map((c) => cell(c.value ? c.value(r) : (r as any)[c.key])).join(","));
  return [head, ...body].join("\r\n");
}

/** خروجی CSV با BOM تا Excel فارسی را درست نشان دهد؛ در صورت نیاز با سربرگ صرافی. */
export async function exportCsv<T>(
  filename: string,
  columns: CsvColumn<T>[],
  rows: T[],
  titleOrMeta?: string | ({ title?: string } & ExcelMeta)
): Promise<string | null> {
  let head = "";
  if (titleOrMeta) {
    const meta = typeof titleOrMeta === "string" ? { title: titleOrMeta } : titleOrMeta;
    const lh = getLetterhead();
    const lines = [lh.name, lh.subtitle, [lh.address, lh.phone, lh.email].filter(Boolean).join(" · ")]
      .filter(Boolean).map(cell);
    if (meta.title) lines.push("", cell(meta.title));
    if (meta.subtitle) lines.push(cell(meta.subtitle));
    lines.push("");
    head = lines.join("\r\n") + "\r\n";
  }
  const blob = new Blob(["\ufeff" + head + toCsv(columns, rows)], { type: "text/csv;charset=utf-8" });
  return saveBlob(blob, filename.endsWith(".csv") ? filename : `${filename}.csv`);
}

function escHtml(v: any): string {
  return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** جلوگیری از اجرای فرمول در Excel وقتی متن با = + - @ شروع شود */
function safeExcel(v: any): string {
  const s = String(v ?? "");
  return /^[=+@]/.test(s) || /^-\D/.test(s) ? `'${s}` : s;
}

export interface ExcelMeta {
  subtitle?: string;
  footer?: string;
  generatedAt?: string;
}

/** خروجی Excel (xls) با سربرگ صرافی، عنوان گزارش، جدول راست‌به‌چپ و تنظیم چاپ. */
export async function exportExcel<T>(
  filename: string,
  columns: CsvColumn<T>[],
  rows: T[],
  titleOrMeta: string | ({ title?: string } & ExcelMeta) = "گزارش"
): Promise<string | null> {
  const meta = typeof titleOrMeta === "string" ? { title: titleOrMeta } : titleOrMeta;
  const title = meta.title || "گزارش";
  const lh = getLetterhead();
  const n = Math.max(1, columns.length);
  const head = columns.map((c) => `<th>${escHtml(c.title)}</th>`).join("");
  const body = rows.map((r) => `<tr>${columns.map((c) => {
    const raw = c.value ? c.value(r) : (r as any)[c.key];
    const rawText = String(raw ?? "");
    const text = rawText.replace(/,/g, "");
    const numeric = raw !== "" && raw != null && !Number.isNaN(Number(text)) && !/^0\d/.test(text);
    const fmtNum = numeric ? (Number.isInteger(Number(text)) ? "#,##0" : "#,##0.00") : "";
    return `<td${numeric ? ` style="mso-number-format:'${fmtNum}';text-align:right"` : ""}>${escHtml(safeExcel(raw))}</td>`;
  }).join("")}</tr>`).join("");
  const contact = [lh.address, lh.phone, lh.email].filter(Boolean).join(" · ");
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
<head><meta charset="utf-8" /><!--[if gte mso 9]><xml><x:ExcelWorkbook><x:ExcelWorksheets><x:ExcelWorksheet>
<x:Name>${escHtml(title)}</x:Name><x:WorksheetOptions><x:DisplayRightToLeft/><x:Print><x:ValidPrinterInfo/>
<x:PaperSizeIndex>9</x:PaperSizeIndex><x:HorizontalResolution>600</x:HorizontalResolution></x:Print>
</x:WorksheetOptions></x:ExcelWorksheet></x:ExcelWorksheets></x:ExcelWorkbook></xml><![endif]--></head>
<body><table dir="rtl" border="1" cellspacing="0" cellpadding="4" style="border-collapse:collapse;font-family:Tahoma;font-size:10.5pt">
<colgroup>${columns.map(() => '<col style="width:120px">').join("")}</colgroup>
<tr><td colspan="${n}" style="font-size:16pt;font-weight:bold;text-align:center;border:0;height:28px">${escHtml(lh.name)}</td></tr>
<tr><td colspan="${n}" style="font-size:9pt;text-align:center;border:0;color:#555">${escHtml(lh.subtitle)}</td></tr>
${contact ? `<tr><td colspan="${n}" style="font-size:8pt;text-align:center;border:0;color:#666">${escHtml(contact)}</td></tr>` : ""}
<tr><td colspan="${n}" style="font-size:12pt;font-weight:bold;text-align:center;border:0;padding-top:8px">${escHtml(title)}</td></tr>
${meta.subtitle ? `<tr><td colspan="${n}" style="font-size:9pt;text-align:center;border:0">${escHtml(meta.subtitle)}</td></tr>` : ""}
<tr><td colspan="${n}" style="font-size:8.5pt;text-align:center;border:0;color:#666">تاریخ گزارش: ${escHtml(meta.generatedAt || todayDisplayTime())}</td></tr>
<tr><td colspan="${n}" style="border:0;height:6px"></td></tr>
<thead><tr style="background:#e8eefb;font-weight:bold;text-align:center">${head}</tr></thead><tbody>${body}</tbody>
${meta.footer ? `<tfoot><tr><td colspan="${n}" style="font-size:8.5pt;text-align:center;border:0;color:#666;padding-top:8px">${escHtml(meta.footer)}</td></tr></tfoot>` : ""}
</table></body></html>`;
  const blob = new Blob(["\ufeff" + html], { type: "application/vnd.ms-excel;charset=utf-8" });
  return saveBlob(blob, filename.endsWith(".xls") ? filename : `${filename}.xls`);
}
