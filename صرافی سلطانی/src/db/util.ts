import { all, first, run, scalar, type SqlValue } from "./database";
import { TABLES } from "./schema.generated";

export const tableColumnsCache = new Map<string, string[]>();

export function tableColumnsOf(table: string): string[] {
  if (!tableColumnsCache.has(table)) {
    const t = TABLES.find((x) => x.name === table);
    tableColumnsCache.set(table, t ? t.columns.map((c) => c.name) : []);
  }
  return tableColumnsCache.get(table)!;
}

export function nowSql(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function todaySql(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function uid(prefix: string): string {
  const t = Date.now().toString(16).toUpperCase();
  const r = Array.from(crypto.getRandomValues(new Uint8Array(5)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  return `${prefix}${t}${r}`;
}

export async function insertRow(table: string, data: Record<string, any>): Promise<number> {
  const cols = tableColumnsOf(table).filter((c) => c in data && c !== "id");
  const vals = cols.map((c) => normalizeValue(data[c]));
  const sql = `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${cols.map(() => "?").join(",")})`;
  const res = await run(sql, vals);
  return res.lastInsertRowid;
}

export async function updateRow(table: string, id: number | string, data: Record<string, any>): Promise<void> {
  const cols = tableColumnsOf(table).filter((c) => c in data && c !== "id");
  if (!cols.length) return;
  const vals = cols.map((c) => normalizeValue(data[c]));
  vals.push(id as any);
  await run(`UPDATE "${table}" SET ${cols.map((c) => `"${c}"=?`).join(",")} WHERE id=?`, vals);
}

export function normalizeValue(v: any): SqlValue {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof Date) return nowSql(v);
  if (v instanceof Uint8Array) return v;
  if (typeof v === "object") return JSON.stringify(v);
  return v as SqlValue;
}

export async function maxId(table: string): Promise<number> {
  return Number((await scalar<number>(`SELECT COALESCE(MAX(id),0) FROM "${table}"`)) ?? 0);
}

export async function exists(table: string, where: string, params: SqlValue[] = []): Promise<boolean> {
  const v = await first(`SELECT 1 AS x FROM "${table}" WHERE ${where} LIMIT 1`, params);
  return !!v;
}

export async function count(table: string, where = "1=1", params: SqlValue[] = []): Promise<number> {
  return Number((await scalar<number>(`SELECT COUNT(*) FROM "${table}" WHERE ${where}`, params)) ?? 0);
}

/** تبدیل رشتهٔ عددی فارسی/عربی/انگلیسی به عدد */
export function toNum(v: any): number {
  if (v === null || v === undefined || v === "") return 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const fa = "۰۱۲۳۴۵۶۷۸۹";
  const ar = "٠١٢٣٤٥٦٧٨٩";
  const s = String(v)
    .replace(/[۰-۹]/g, (d) => String(fa.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(ar.indexOf(d)))
    .replace(/\u066b/g, ".")
    .replace(/[\u2212\u2012\u2013\u2014]/g, "-")
    .replace(/[,\u066c\u060c\s]/g, "")
    .replace(/[^\d.+-]/g, "");
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
}

export const num = toNum;

export function sqlLike(s: string): string {
  return `%${s.replace(/[%_]/g, (m) => "\\" + m)}%`;
}

export async function logActivity(module: string, action: string, ref: string, details: string, user: { uid?: string; name?: string; branch_id?: string } = {}) {
  try {
    await run(
      `INSERT INTO activity_alerts (uid, module, branch_id, activity, user_id, user_name, activity_time, details, created_at, import_query)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [uid("ACT"), module || "", user.branch_id ?? null, action || "", user.uid ?? null, user.name ?? null, nowSql(), String(details ?? ""), nowSql(), "no"]
    );
  } catch (e) { console.warn("audit failed", e); }
}

export async function listCurrencies(): Promise<Record<string, any>[]> {
  const rows = await all<Record<string, any>>(`SELECT * FROM currencies ORDER BY is_high DESC, id`);
  const { sortCurrencies } = await import("../lib/prefs");
  return sortCurrencies(rows as Array<Record<string, any> & { uid: string }>);
}

export function isYes(v: any): boolean {
  return ["1", "yes", "true", "on", 1, true].includes(v);
}
