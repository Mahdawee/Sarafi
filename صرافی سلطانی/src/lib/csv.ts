import { saveBlob } from "../db/export";

export type CsvColumn<T = any> = { key: string; title: string; value?: (row: T) => any };

function cell(v: any): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv<T>(columns: CsvColumn<T>[], rows: T[]): string {
  const head = columns.map((c) => cell(c.title)).join(",");
  const body = rows.map((r) => columns.map((c) => cell(c.value ? c.value(r) : (r as any)[c.key])).join(","));
  return [head, ...body].join("\r\n");
}

/** خروجی CSV با BOM تا Excel فارسی را درست نشان دهد */
export async function exportCsv<T>(filename: string, columns: CsvColumn<T>[], rows: T[]): Promise<string | null> {
  const blob = new Blob(["\ufeff" + toCsv(columns, rows)], { type: "text/csv;charset=utf-8" });
  return saveBlob(blob, filename.endsWith(".csv") ? filename : `${filename}.csv`);
}

function escHtml(v: any): string {
  return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** خروجی Excel (xls) با ساختار جدول و راست‌به‌چپ؛ همهٔ سلول‌ها متن امن هستند. */
export async function exportExcel<T>(filename: string, columns: CsvColumn<T>[], rows: T[], title = "گزارش"): Promise<string | null> {
  const head = columns.map((c) => `<th>${escHtml(c.title)}</th>`).join("");
  const body = rows.map((r) => `<tr>${columns.map((c) => {
    const raw = c.value ? c.value(r) : (r as any)[c.key];
    const numeric = raw !== "" && raw != null && !Number.isNaN(Number(String(raw).replace(/,/g, "")));
    return `<td${numeric ? ' style="mso-number-format:\\@";' : ""}>${escHtml(raw)}</td>`;
  }).join("")}</tr>`).join("");
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
<head><meta charset="utf-8" /><!--[if gte mso 9]><xml><x:ExcelWorkbook><x:ExcelWorksheets><x:ExcelWorksheet>
<x:Name>${escHtml(title)}</x:Name><x:WorksheetOptions><x:DisplayRightToLeft/></x:WorksheetOptions>
</x:ExcelWorksheet></x:ExcelWorksheets></x:ExcelWorkbook></xml><![endif]--></head>
<body><table dir="rtl" border="1" style="border-collapse:collapse;font-family:Tahoma;font-size:11px">
<thead><tr style="background:#eee;font-weight:bold">${head}</tr></thead><tbody>${body}</tbody></table></body></html>`;
  const blob = new Blob(["\ufeff" + html], { type: "application/vnd.ms-excel;charset=utf-8" });
  return saveBlob(blob, filename.endsWith(".xls") ? filename : `${filename}.xls`);
}
