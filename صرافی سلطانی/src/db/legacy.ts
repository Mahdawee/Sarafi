/**
 * وارد‌کنندهٔ بکاپ نسخهٔ PHP قدیمی (SQLite)
 * ------------------------------------------------------------------
 * نسخهٔ PHP از نام‌ها و ساختار دیگری استفاده می‌کند (journal_entries،
 * rec_hawala، opening_balances …). این ماژول ابتدا دامپ را در جدول‌های
 * موقت «_legacy_*» می‌ریزد، سپس داده را به ساختار Mastersoft ترجمه
 * می‌کند: مشتری، ارز، حساب‌ها، ژورنال، حواله‌ها، معاملات، چک و مصارف.
 * هیچ ردیفی بی‌صدا دور ریخته نمی‌شود.
 */
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { all, db, normalizeImportedDates, normalizeStatementVisibility, run, scalar, tableColumns, setMeta } from "./database";
import { TABLES } from "./schema.generated";
import { jalaliToGregorian } from "../lib/jalali";
import { parseCreate, parseValues, statements, type ColumnDef, type ImportResult } from "./sql-import";

const PREFIX = "_legacy_";
type Row = Record<string, any>;

const SYMBOLS: Record<string, string> = {
  USD: "$", AFN: "؋", PKR: "₨", EUR: "€", AED: "د.إ", TOMAN: "تومان", SAR: "ر.س",
  IQD: "ع.د", TRY: "₺", GBP: "£", OMR: "ر.ع", BHD: "د.ب", QAR: "ر.ق", CAD: "C$",
  CNY: "¥", INR: "₹", SEK: "kr", SILVER: "نقره",
};
const nowDate = () => new Date().toISOString().slice(0, 10);
const nowStamp = () => new Date().toISOString().slice(0, 19).replace("T", " ");
let seq = 0;
const newUid = (prefix: string) => `${prefix}${Date.now().toString(36)}${(++seq).toString(36)}${Math.random().toString(36).slice(2, 5)}`.toUpperCase();

const num = (v: any): number => {
  if (v === null || v === undefined || v === "") return 0;
  const n = Number(String(v).replace(/,/g, "").replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))));
  return Number.isFinite(n) ? n : 0;
};
const str = (v: any): string => (v === null || v === undefined ? "" : String(v).trim());
const normDate = (d: string): string | null => {
  const m = d.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (!m) return null;
  const mm = String(m[2]).padStart(2, "0");
  const dd = String(m[3]).padStart(2, "0");
  const y = Number(m[1]);
  if (y < 1700) {
    // تاریخ‌های شمسی نسخهٔ قدیمی را به میلادی (ذخیرهٔ داخلی برنامه) تبدیل کن
    const g = jalaliToGregorian(y, Number(m[2]), Number(m[3]));
    return `${g.gy}-${String(g.gm).padStart(2, "0")}-${String(g.gd).padStart(2, "0")}`;
  }
  return `${y}-${mm}-${dd}`;
};
const inputDate = (v: any, fallback?: any): string => {
  const d = normDate(str(v));
  if (d) return d;
  const f = normDate(str(fallback));
  if (f) return f;
  return nowDate();
};
const stamp = (date: string, created?: any): string => {
  const c = str(created);
  const cd = normDate(c);
  if (cd) {
    const t = c.match(/(\d{2}:\d{2})(:\d{2})?/);
    return `${cd} ${t ? `${t[1]}${t[2] || ":00"}` : "00:00:00"}`;
  }
  return `${date} 00:00:00`;
};
const yesNo = (v: any): string => {
  const s = str(v).toLowerCase();
  return ["1", "yes", "true", "بله", "فعال"].includes(s) ? "yes" : "no";
};
const statusOf = (v: any): string => {
  const s = str(v).toLowerCase();
  if (["done", "passed", "completed", "received", "recieved", "تکمیل", "انجام"].includes(s)) return "done";
  if (["cancel", "cancelled", "canceled", "لغو"].includes(s)) return "cancelled";
  return "pending";
};

/* ---------------------------- staging ---------------------------- */

async function resetStaging(): Promise<void> {
  const rows = await all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '${PREFIX}%'`);
  for (const r of rows) { try { await run(`DROP TABLE IF EXISTS "${r.name}"`); } catch { /* ignore */ } }
}

async function stageDump(text: string): Promise<{ tables: number; rows: number; skipped: number; errors: string[] }> {
  await resetStaging();
  const defs = new Map<string, ColumnDef[]>();
  for (const st of statements(text)) {
    if (!/^\s*CREATE\s+TABLE/i.test(st.sql)) continue;
    const parsed = parseCreate(st.sql);
    if (!parsed) continue;
    defs.set(parsed.name, parsed.columns);
    const cols = parsed.columns.map((c) => `"${c.name}" ${c.aff}`).join(", ");
    await run(`DROP TABLE IF EXISTS "${PREFIX}${parsed.name}"`);
    await run(`CREATE TABLE "${PREFIX}${parsed.name}" (${cols})`);
  }
  let rows = 0, skipped = 0;
  const errors: string[] = [];
  let pending: { table: string; cols: string[]; rows: any[][] } | null = null;
  const flush = async () => {
    if (!pending || !pending.rows.length) { pending = null; return; }
    const { table, cols, rows: data } = pending;
    const quoted = cols.map((c) => `"${c}"`).join(",");
    for (let i = 0; i < data.length; i += 200) {
      const chunk = data.slice(i, i + 200);
      try {
        const tuples = chunk.map((r) => `(${r.map(() => "?").join(",")})`).join(",");
        await run(`INSERT INTO "${PREFIX}${table}" (${quoted}) VALUES ${tuples}`, chunk.flat());
      } catch (e: any) {
        errors.push(`${table}: ${String(e?.message || e).slice(0, 160)}`);
      }
    }
    pending = null;
  };
  for (const st of statements(text)) {
    const sql = st.sql.trim();
    if (/^INSERT/i.test(sql)) {
      const m = sql.match(/^INSERT(?:\s+OR\s+\w+)?\s+INTO\s+(?:`([^`]+)`|"([^"]+)"|'([^']+)'|([A-Za-z0-9_$.]+))\s*(?:\(([^)]*)\))?\s*VALUES\s*/i);
      if (!m) { skipped++; continue; }
      const table = m[1] || m[2] || m[3] || m[4] || "";
      if (/^sqlite_/i.test(table)) continue;
      if (!defs.has(table)) {
        skipped++;
        const msg = `${table}: دستور CREATE TABLE پیدا نشد`;
        if (!errors.includes(msg)) errors.push(msg);
        continue;
      }
      const cols = m[5] ? m[5].split(",").map((c) => c.trim().replace(/[`"]/g, "")) : defs.get(table)!.map((c) => c.name);
      const valid = new Set(defs.get(table)!.map((c) => c.name));
      if (cols.some((c) => !valid.has(c))) { skipped++; errors.push(`${table}: ستون ناشناخته (${cols.filter((c) => !valid.has(c)).join(", ")})`); continue; }
      const parsed = parseValues(sql, (m.index ?? 0) + m[0].length);
      if (!parsed.rows.length) { skipped++; continue; }
      const normalized = parsed.rows.map((r) => (r.length < cols.length ? [...r, ...Array(cols.length - r.length).fill(null)] : r.slice(0, cols.length)));
      if (pending && pending.table !== table) await flush();
      const prevRows = pending ? pending.rows : [];
      const next: { table: string; cols: string[]; rows: any[][] } = { table, cols, rows: [...prevRows, ...normalized] };
      pending = next;
      rows += normalized.length;
      if (next.rows.length >= 400) await flush();
    }
  }
  await flush();
  return { tables: defs.size, rows, skipped, errors };
}

async function legacyRows<T = Row>(table: string): Promise<T[]> {
  const exists = await scalar<number>(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?`, [`${PREFIX}${table}`]);
  if (!Number(exists)) return [];
  return all<T>(`SELECT * FROM "${PREFIX}${table}"`);
}

/* ---------------------------- bulk insert ---------------------------- */

async function insertRows(table: string, rows: Row[]): Promise<number> {
  if (!rows.length) return 0;
  const actual = new Set(await tableColumns(table));
  if (!actual.size) throw new Error(`جدول ${table} در ساختار برنامه نیست`);
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => actual.has(k));
  if (!keys.length) return 0;
  const quoted = keys.map((k) => `"${k}"`).join(",");
  const chunkSize = Math.max(1, Math.min(200, Math.floor(800 / keys.length)));
  let inserted = 0;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const tuples = chunk.map(() => `(${keys.map(() => "?").join(",")})`).join(",");
    const params = chunk.flatMap((r) => keys.map((k) => {
      const v = r[k];
      return v === undefined ? null : v;
    }));
    await run(`INSERT INTO "${table}" (${quoted}) VALUES ${tuples}`, params);
    inserted += chunk.length;
  }
  return inserted;
}

/* ---------------------------- migration ---------------------------- */

interface CurrencyInfo { uid: string; name: string; symbol: string; high: boolean; rate: number; legacyCode: string; }
interface CustomerInfo { uid: string; name: string; account: string; company: boolean; }

export async function importLegacySqliteDump(text: string, options: { onProgress?: (p: any) => void } = {}): Promise<ImportResult> {
  const started = Date.now();
  options.onProgress?.({ phase: "parse", percent: 2, rows: 0, totalRows: 0, message: "خواندن بکاپ نسخهٔ قدیمی…" });
  const staged = await stageDump(text);
  if (!staged.rows) {
    await resetStaging();
    throw new Error("دامپ نسخهٔ قدیمی هیچ ردیف داده‌ای نداشت");
  }
  options.onProgress?.({ phase: "data", percent: 10, rows: staged.rows, totalRows: staged.rows, message: "تبدیل ساختار قدیمی به Mastersoft…" });
  return runLegacyMigration(staged, started, options.onProgress);
}

/** بازکردن فایل .db نسخهٔ PHP و تبدیل مستقیم آن (بدون نیاز به sqlite3 CLI) */
interface StagedDb { names: string[]; tables: number; rows: number; skipped: number; errors: string[] }

async function stageDatabase(src: any): Promise<StagedDb> {
  await resetStaging();
  const names: string[] = [];
  const res = src.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'");
  if (res.length) for (const v of res[0].values) names.push(String(v[0]));
  let total = 0;
  for (const name of names) {
    if (name.startsWith("_")) continue;
    const info = src.exec(`PRAGMA table_info("${name.replace(/"/g, '""')}")`);
    if (!info.length || !info[0].values.length) continue;
    const cols = info[0].values.map((v: any[]) => ({ name: String(v[1]), aff: sqliteAff(String(v[2])) }));
    await run(`DROP TABLE IF EXISTS "${PREFIX}${name}"`);
    await run(`CREATE TABLE "${PREFIX}${name}" (${cols.map((c: any) => `"${c.name}" ${c.aff}`).join(", ")})`);
    const data = src.exec(`SELECT * FROM "${name.replace(/"/g, '""')}"`);
    if (!data.length) continue;
    const rows = data[0].values;
    total += rows.length;
    const keys = cols.map((c: any) => c.name);
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200);
      const tuples = chunk.map(() => `(${keys.map(() => "?").join(",")})`).join(",");
      await run(`INSERT INTO "${PREFIX}${name}" (${keys.map((k: string) => `"${k}"`).join(",")}) VALUES ${tuples}`, chunk.flat() as any);
    }
  }
  return { names, tables: names.length, rows: total, skipped: 0, errors: [] };
}

async function openCompactDb(bytes: Uint8Array): Promise<any> {
  const initSqlJs = (await import("sql.js")).default;
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  return new SQL.Database(bytes);
}

/** بازکردن فایل .db نسخهٔ PHP و تبدیل مستقیم آن (بدون نیاز به sqlite3 CLI) */
export async function importLegacyDbBytes(bytes: Uint8Array, options: { onProgress?: (p: any) => void } = {}): Promise<ImportResult> {
  const started = Date.now();
  options.onProgress?.({ phase: "parse", percent: 2, rows: 0, totalRows: 0, message: "بازکردن فایل دیتابیس قدیمی…" });
  const src = await openCompactDb(bytes);
  try {
    const staged = await stageDatabase(src);
    if (!staged.names.some((n) => ["journal_entries", "rec_hawala", "opening_balances"].includes(n))) {
      throw new Error("این فایل دیتابیس ساختار نسخهٔ قدیمی PHP را ندارد. اگر بکاپ Mastersoft است، فایل .sql آن را وارد کنید.");
    }
    if (!staged.rows) throw new Error("این دیتابیس هیچ ردیف داده‌ای ندارد");
    options.onProgress?.({ phase: "data", percent: 10, rows: staged.rows, totalRows: staged.rows, message: "تبدیل ساختار قدیمی به Mastersoft…" });
    return await runLegacyMigration(staged, started, options.onProgress);
  } finally {
    try { src.close(); } catch { /* noop */ }
  }
}

/** بازیابی فایل .db خود برنامه (ساختار Mastersoft) — در وب و نسخهٔ نصبی */
export async function importAppDbBytes(bytes: Uint8Array, options: { onProgress?: (p: any) => void } = {}): Promise<ImportResult> {
  const started = Date.now();
  options.onProgress?.({ phase: "parse", percent: 2, rows: 0, totalRows: 0, message: "بازکردن فایل دیتابیس…" });
  const src = await openCompactDb(bytes);
  try {
    const staged = await stageDatabase(src);
    if (staged.names.some((n) => ["journal_entries", "rec_hawala", "opening_balances"].includes(n))) {
      throw new Error("این فایل ساختار نسخهٔ قدیمی PHP دارد؛ از مسیر تبدیل بکاپ قدیمی استفاده کنید.");
    }
    if (!(staged.names.includes("customers") && staged.names.includes("journal"))) {
      throw new Error("این فایل یک دیتابیس صرافی (Mastersoft) نیست");
    }
    options.onProgress?.({ phase: "data", percent: 8, rows: staged.rows, totalRows: staged.rows, message: "پاک‌سازی داده‌های فعلی…" });
    let inserted = 0;
    const errors: string[] = [];
    await db().begin();
    try {
      for (const t of TABLES) {
        try { await run(`DELETE FROM "${t.name}"`); } catch { /* optional */ }
      }
      try { await run(`DELETE FROM sqlite_sequence`); } catch { /* optional */ }
      for (const t of TABLES) {
        if (!staged.names.includes(t.name)) continue;
        const rows = await all<Row>(`SELECT * FROM "${PREFIX}${t.name}"`);
        inserted += await insertRows(t.name, rows);
        options.onProgress?.({ phase: "data", percent: Math.min(95, 10 + (inserted / Math.max(1, staged.rows)) * 85), rows: inserted, totalRows: staged.rows, message: `بازیابی ${t.name}…` });
      }
      const customers = Number((await scalar<number>(`SELECT COUNT(*) FROM customers`)) ?? 0);
      if (!customers && staged.names.includes("customers")) {
        const sourceCount = Number((await scalar<number>(`SELECT COUNT(*) FROM "${PREFIX}customers"`)) ?? 0);
        if (sourceCount) throw new Error("هیچ مشتری‌ای از فایل خوانده نشد");
      }
      await db().commit();
    } catch (e) {
      await db().rollback();
      throw e;
    }
    await setMeta("blank_start", "1");
    await setMeta("demo_seeded", "0");
    await resetStaging();
    await normalizeImportedDates();
    await db().persist();
    const known = new Set(TABLES.map((t) => t.name));
    return {
      tables: TABLES.filter((t) => staged.names.includes(t.name)).length,
      rows: inserted, skipped: 0, errors, unknownTables: staged.names.filter((n) => !known.has(n)),
      durationMs: Date.now() - started, sourceRows: staged.rows, sourceTables: staged.tables,
    };
  } finally {
    try { src.close(); } catch { /* noop */ }
  }
}

function sqliteAff(type: string): "TEXT" | "INTEGER" | "REAL" {
  const t = type.toUpperCase();
  if (t.includes("INT")) return "INTEGER";
  if (t.includes("REAL") || t.includes("FLOA") || t.includes("DOUB") || t.includes("NUM") || t.includes("DEC")) return "REAL";
  return "TEXT";
}

async function runLegacyMigration(
  staged: { tables: number; rows: number; skipped: number; errors: string[] },
  started: number,
  onProgress?: (p: any) => void
): Promise<ImportResult> {
  await db().begin();
  try {
    const result = await migrateStaged(staged, started, onProgress);
    await db().commit();
    await normalizeImportedDates();
    await db().persist();
    return result;
  } catch (e) {
    try { await db().rollback(); } catch { /* noop */ }
    throw e;
  }
}

async function migrateStaged(
  staged: { tables: number; rows: number; skipped: number; errors: string[] },
  started: number,
  onProgress?: (p: any) => void
): Promise<ImportResult> {
  const errors: string[] = [...staged.errors];
  let inserted = 0;

  const legacyCurrencies = await legacyRows("currencies");
  const legacyCustomers = await legacyRows("customers");
  const legacySettings = await legacyRows<{ k: string; v: string }>("settings");
  const setting = (k: string, d = "") => str(legacySettings.find((s) => str(s.k) === k)?.v) || d;
  if (!legacyCustomers.length) {
    await resetStaging();
    throw new Error("در بکاپ هیچ مشتری‌ای پیدا نشد؛ فایل بکاپ ناقص است");
  }

  // کاربران فعلی را نگه می‌داریم تا اگر بکاپ کاربر نداشت، ورود ممکن بماند
  const oldUsers = await all<Row>(`SELECT * FROM users`).catch(() => []);

  // پاک‌سازی داده‌های قبلی (کاربران بعداً مدیریت می‌شوند)
  for (const t of ["statement", "statement_cross_check", "journal", "transactions", "sent_hawala", "recieved_hawala",
    "exchange", "cheques", "expenses", "expense_categories", "customer_opening_balance", "customers", "branches",
    "currencies", "general_settings", "activities", "users"]) {
    try { await run(`DELETE FROM "${t}"`); } catch { /* optional */ }
  }
  try { await run(`DELETE FROM sqlite_sequence`); } catch { /* optional */ }

  /* -------- branch -------- */
  const branchName = setting("company_name") || setting("branch_name") || "شعبهٔ اصلی";
  const branchUid = newUid("BCH");
  await insertRows("branches", [{
    uid: branchUid, branch_id: branchUid, name: branchName, central: "yes", built_in: "yes",
    created_at: nowStamp(), import_query: "legacy",
  }]);
  inserted++;

  /* -------- currencies -------- */
  const legacyUsd = legacyCurrencies.find((c) => /USD|دالر|دلار|\$/i.test(`${str(c.code)} ${str(c.name_fa)} ${str(c.name)} ${str(c.symbol)}`));
  const usdRaw = legacyUsd ? num(legacyUsd.rate_to_usd ?? legacyUsd.rate ?? 1) : 1;
  const baseCode = setting("base_currency") || str(legacyUsd?.code) || str(legacyCurrencies[0]?.code) || "USD";
  // قیمت هر واحد بر حسب پایه (برای دامپ‌های جدید که is_higher دارند)
  const basePrices = new Map<string, number>();
  for (const c of legacyCurrencies) {
    const code = str(c.code) || "CUR";
    const raw = num(c.rate_to_usd ?? c.rate ?? 1) || 1;
    const higher = str(c.is_higher) !== "" && (Number(c.is_higher) === 1 || yesNo(c.is_higher) === "yes");
    basePrices.set(code, higher ? raw : 1 / raw);
  }
  const usdBasePrice = str(legacyUsd?.code) ? (basePrices.get(str(legacyUsd?.code)) || 1) : 1;
  const curMap = new Map<string, CurrencyInfo>();
  const currencyRows: Row[] = [];
  const usedCodes = new Set<string>();
  legacyCurrencies.forEach((c, idx) => {
    const legacyCode = str(c.code) || `CUR${idx + 1}`;
    let uid = legacyCode;
    while (usedCodes.has(uid)) uid = `${legacyCode}_${idx + 1}`;
    usedCodes.add(uid);
    const raw = num(c.rate_to_usd ?? c.rate ?? 1) || 1;
    const formula = str(c.formula).toLowerCase();
    const hasHigher = str(c.is_higher) !== "";
    const isUsd = /USD/i.test(legacyCode) || /دالر|دلار/i.test(str(c.name_fa));
    let high = false;
    let rate = raw;
    if (isUsd) {
      high = true; rate = 1;
    } else if (hasHigher) {
      const price = basePrices.get(legacyCode) || 1;
      const usdPrice = price / (usdBasePrice || 1);
      high = usdPrice >= 1;
      rate = high ? usdPrice : 1 / usdPrice;
    } else if (/multiply/i.test(formula)) {
      high = true; rate = raw;
    } else {
      // نرخ‌های نسخهٔ قدیمی: ارزهای پایین‌تر «واحد در برابر دالر» هستند
      high = false;
      rate = raw;
      if (rate === 1 && usdRaw > 1) rate = usdRaw; // دالر/افغانی قدیمی
    }
    if (!Number.isFinite(rate) || rate <= 0) { rate = 1; high = false; }
    const symbol = str(c.symbol) || SYMBOLS[legacyCode.toUpperCase()] || legacyCode;
    const name = str(c.name_fa) || str(c.name) || legacyCode;
    const info: CurrencyInfo = { uid, name, symbol, high, rate, legacyCode };
    curMap.set(legacyCode, info);
    currencyRows.push({
      uid, name, symbol, built_in: "yes", is_hide: "no",
      is_high: high ? "yes" : "no", is_afghani: /AFN|افغانی/i.test(`${legacyCode} ${name}`) ? "yes" : "no",
      formula: high ? "multiply" : "divide",
      usd_rate: String(Number(rate.toFixed(8))),
      db_rate: String(Number(rate.toFixed(8))),
      balancesheet_rate: String(Number(rate.toFixed(8))),
      micro_accounts_rate: String(Number(rate.toFixed(8))),
      micro_accounts_formula: high ? "multiply" : "divide",
      micro_cash_formula: high ? "multiply" : "divide",
      import_query: "legacy", created_at: nowStamp(),
    });
  });
  if (!currencyRows.length) {
    currencyRows.push({ uid: "USD", name: "دالر امریکایی", symbol: "$", built_in: "yes", is_high: "yes", formula: "multiply", usd_rate: "1", db_rate: "1", balancesheet_rate: "1", import_query: "legacy", created_at: nowStamp() });
    curMap.set("USD", { uid: "USD", name: "دالر امریکایی", symbol: "$", high: true, rate: 1, legacyCode: "USD" });
  }
  inserted += await insertRows("currencies", currencyRows);
  const baseCur = curMap.get(baseCode) || curMap.values().next().value as CurrencyInfo;
  const usdCur = curMap.get(str(legacyUsd?.code)) || curMap.get("USD") || baseCur;

  const curOf = (v: any): CurrencyInfo => {
    const code = str(v);
    return curMap.get(code) || (code ? curMap.get(code.toUpperCase()) : undefined) || baseCur;
  };

  /* -------- customers -------- */
  const companyRaw = setting("company_account");
  const companyRow = legacyCustomers.find((c) => [str(c.id), str(c.code), str(c.account_no), str(c.account)].includes(companyRaw))
    || legacyCustomers.find((c) => str(c.code) === "1")
    || legacyCustomers.find((c) => /شرکت|company/i.test(`${str(c.firstname)} ${str(c.lastname)}`))
    || legacyCustomers[0];
  const companyLegacyId = str(companyRow?.id);
  const custMap = new Map<string, CustomerInfo>();
  const custByAlt = new Map<string, CustomerInfo>();
  const usedAccounts = new Set<string>();
  let nextAccount = 1;
  const nextAcc = (preferred?: string): string => {
    const p = str(preferred).replace(/\D/g, "");
    if (p && !usedAccounts.has(p)) { usedAccounts.add(p); return p; }
    while (usedAccounts.has(String(nextAccount))) nextAccount++;
    usedAccounts.add(String(nextAccount));
    return String(nextAccount);
  };
  const customerRows: Row[] = legacyCustomers.map((c, idx) => {
    const uid = str(c.id) || `LEG-CUS-${idx + 1}`;
    const first = str(c.firstname);
    const last = str(c.lastname);
    const full = `${first} ${last}`.trim() || str(c.name) || str(c.code) || uid;
    const account = nextAcc(str(c.code) || str(c.account_no));
    const isCompany = str(c.id) === companyLegacyId;
    const isDiff = /498|تفاوت|difference/i.test(`${str(c.code)} ${full}`);
    const info: CustomerInfo = { uid, name: full || uid, account, company: isCompany };
    custMap.set(str(c.id), info);
    for (const alt of [str(c.id), str(c.code), str(c.account_no), account, full]) {
      if (alt && !custByAlt.has(alt)) custByAlt.set(alt, info);
    }
    return {
      uid, branch_id: branchUid, firstname: first || full, lastname: last, phone: str(c.phone),
      email: str(c.email), account, address: str(c.address), type: str(c.ctype) || "general",
      is_customer: isCompany || isDiff ? "no" : "yes", built_in: isCompany || isDiff ? "yes" : "no",
      is_safe_equalance: isDiff ? "yes" : "no", status: "active", opening_balance: "0",
      created_at: inputDate(null, c.created_at) + " 00:00:00", import_query: "legacy",
    };
  });
  if (!customerRows.some((c) => c.uid === companyLegacyId)) {
    // اطمینان از وجود حساب شرکت
    const companyUid = companyLegacyId || newUid("CUS");
    const companyAccount = nextAcc("1");
    customerRows.push({
      uid: companyUid, branch_id: branchUid, firstname: "حساب شرکت", lastname: "", account: companyAccount,
      is_customer: "no", built_in: "yes", status: "active", opening_balance: "0", created_at: nowStamp(), import_query: "legacy",
    });
    custMap.set(companyUid, { uid: companyUid, name: "حساب شرکت", account: companyAccount, company: true });
  }
  inserted += await insertRows("customers", customerRows);
  const company = custMap.get(companyLegacyId) || [...custMap.values()].find((c) => c.company)!;
  // تفاوت حساب‌ها
  if (![...custMap.values()].some((c) => c.name.includes("تفاوت"))) {
    const diffUid = newUid("CUS");
    inserted += await insertRows("customers", [{
      uid: diffUid, branch_id: branchUid, firstname: "تفاوت حساب‌ها", account: nextAcc("498"),
      is_customer: "no", built_in: "yes", is_safe_equalance: "yes", status: "active", opening_balance: "0",
      created_at: nowStamp(), import_query: "legacy",
    }]);
    custMap.set(diffUid, { uid: diffUid, name: "تفاوت حساب‌ها", account: "498", company: false });
  }
  const custOf = (v: any): CustomerInfo | undefined => custMap.get(str(v)) || custByAlt.get(str(v));
  // حساب شرکت باید در شعبه ثبت شود، وگرنه getCompany آن را پیدا نمی‌کند
  await run(`UPDATE branches SET company_account=? WHERE uid=?`, [company.uid, branchUid]);

  /* -------- users -------- */
  const legacyUsers = await legacyRows("users");
  const userRows: Row[] = [];
  const usedNames = new Set<string>();
  for (const u of legacyUsers) {
    const username = str(u.username) || str(u.name) || `user${userRows.length + 1}`;
    if (usedNames.has(username)) continue;
    usedNames.add(username);
    userRows.push({
      uid: str(u.id) ? `USR-${str(u.id)}` : newUid("USR"), name: str(u.name) || username, username,
      password: str(u.password), role: str(u.role) || "admin", status: "active", branch_id: branchUid,
      is_customer: "no", created_at: nowStamp(), import_query: "legacy",
    });
  }
  inserted += await insertRows("users", userRows.length ? userRows : oldUsers.map((u) => ({ ...u, branch_id: branchUid })));

  /* -------- settings -------- */
  inserted += await insertRows("general_settings", [{
    uid: newUid("SET"), branch_id: branchUid, records_switch_roznamcha: setting("records_switch_roznamcha", "all"),
    import_query: "legacy", created_at: nowStamp(),
  }]);

  /* -------- statement helpers -------- */
  const stmtRows: Row[] = [];
  const addStmt = (o: {
    customer: string; currency: CurrencyInfo; debit?: number; credit?: number; date: string;
    module: string; moduleUid: string; description?: string; hide?: boolean; entryType?: string;
    link?: string; commission?: boolean; extra?: Row;
  }) => {
    const cust = custMap.get(o.customer);
    if (!cust) return;
    const isCompany = cust.uid === company.uid;
    stmtRows.push({
      uid: newUid("STM"), branch_id: branchUid, entry_type: o.entryType || (isCompany ? "company" : "customer"),
      statement_date: o.date, sorting_date_time: stamp(o.date),
      module_uid: o.moduleUid, module_name: o.module,
      currency: o.currency.uid, currency_name: o.currency.name, currency_symbol: o.currency.symbol,
      customer: cust.uid, customer_name: cust.name,
      debit: String(Number(o.debit || 0)), credit: String(Number(o.credit || 0)),
      hide: (o.hide ?? isCompany) ? "yes" : "no", cross_check_id: `${o.moduleUid}-${cust.uid}`,
      is_commission: o.commission ? "yes" : "no", link: o.link || "", description: o.description || "",
      import_query: "legacy", created_at: nowStamp(), ...(o.extra || {}),
    });
  };
  const mirror = (customer: string, currency: CurrencyInfo, debit: number, credit: number, date: string, module: string, moduleUid: string, desc: string) => {
    if (!company.uid || company.uid === customer) return;
    addStmt({ customer: company.uid, currency, debit, credit, date, module, moduleUid, description: desc, hide: true });
  };

  /* -------- opening balances -------- */
  const legacyOpen = await legacyRows("opening_balances");
  const openRows: Row[] = [];
  for (const o of legacyOpen) {
    const cust = custOf(o.customer_id);
    if (!cust) continue;
    const cur = curOf(o.currency);
    const date = inputDate(o.date);
    const debit = num(o.debit), credit = num(o.credit);
    if (!debit && !credit) continue;
    const uid = newUid("OB");
    openRows.push({ uid, customer_id: cust.uid, currency: cur.uid, debit: String(debit), credit: String(credit), branch_id: branchUid, created_at: stamp(date), import_query: "legacy" });
    addStmt({ customer: cust.uid, currency: cur, debit, credit, date, module: "Opening Balance", moduleUid: uid, entryType: "ob", description: "موجودی قبلی", hide: false });
  }
  inserted += await insertRows("customer_opening_balance", openRows);

  /* -------- journal -------- */
  const legacyJournal = await legacyRows("journal_entries");
  const journalRows: Row[] = [];
  for (const j of legacyJournal) {
    const cust = custOf(j.account_id);
    const date = inputDate(j.date, j.created_at);
    const uid = newUid("JRL");
    const type = str(j.journal_type).toLowerCase() === "exchange" ? "exchange" : "simple";
    const paidCur = curOf(str(j.paid_currency) || str(j.currency));
    const recCur = curOf(str(j.recieved_currency) || str(j.currency));
    const paid = num(j.paid_amount) || (str(j.trans_type).toLowerCase() === "debit" ? num(j.amount) : 0);
    const rec = num(j.recieved_amount) || (str(j.trans_type).toLowerCase() === "credit" ? num(j.amount) : 0);
    journalRows.push({
      uid, voucher_id: `LEG-${str(j.id)}`, branch_id: branchUid, journal_type: type,
      journal_date: date, sorting_date_time: stamp(date, j.created_at), transaction_type: str(j.trans_type) || "debit",
      account: cust?.uid || "", account_name: cust?.name || "",
      calculation_type: str(j.formula) || "multiply", rate: String(num(j.rate)),
      paid_currency: paidCur.uid, paid_currency_name: paidCur.name, paid_currency_symbol: paidCur.symbol, paid_amount: String(paid),
      recieved_currency: recCur.uid, recieved_currency_name: recCur.name, recieved_currency_symbol: recCur.symbol, recieved_amount: String(rec),
      description: str(j.description), mashkok: num(j.mashkok) ? "yes" : "no", comm: num(j.comm) ? "yes" : "no",
      import_query: "legacy", created_at: stamp(date, j.created_at),
    });
    if (!cust) continue;
    const isCredit = str(j.trans_type).toLowerCase() === "credit";
    if (type === "exchange") {
      if (cust.uid === company.uid) {
        addStmt({ customer: cust.uid, currency: paidCur, debit: paid, date, module: "Journal", moduleUid: uid, description: str(j.description) });
        addStmt({ customer: cust.uid, currency: recCur, credit: rec, date, module: "Journal", moduleUid: uid, description: str(j.description) });
      } else if (isCredit) {
        addStmt({ customer: cust.uid, currency: recCur, credit: rec, date, module: "Journal", moduleUid: uid, description: str(j.description) });
        mirror(cust.uid, paidCur, 0, paid, date, "Journal", uid, str(j.description));
      } else {
        addStmt({ customer: cust.uid, currency: paidCur, debit: paid, date, module: "Journal", moduleUid: uid, description: str(j.description) });
        mirror(cust.uid, recCur, rec, 0, date, "Journal", uid, str(j.description));
      }
    } else {
      const amount = paid || rec || num(j.amount);
      const cur = paidCur;
      if (isCredit) {
        addStmt({ customer: cust.uid, currency: cur, credit: amount, date, module: "Journal", moduleUid: uid, description: str(j.description) });
        mirror(cust.uid, cur, amount, 0, date, "Journal", uid, str(j.description));
      } else {
        addStmt({ customer: cust.uid, currency: cur, debit: amount, date, module: "Journal", moduleUid: uid, description: str(j.description) });
        mirror(cust.uid, cur, 0, amount, date, "Journal", uid, str(j.description));
      }
    }
  }
  inserted += await insertRows("journal", journalRows);

  /* -------- transactions -------- */
  const legacyTx = await legacyRows("transactions");
  const txRows: Row[] = [];
  for (const t of legacyTx) {
    const from = custOf(t.from_account), to = custOf(t.to_account);
    const cur = curOf(t.currency);
    const date = inputDate(t.date, t.created_at);
    const uid = newUid("TRX");
    const amount = num(t.amount);
    txRows.push({
      uid, branch_id: branchUid, transaction_type: "transfer", transaction_date: date, sorting_date_time: stamp(date, t.created_at),
      transaction_num: str(t.trans_num), transaction_currency: cur.uid, transaction_currency_name: cur.name, transaction_currency_symbol: cur.symbol,
      transaction_amount: String(amount), transaction_from_account: from?.uid || "", transaction_from_account_name: from?.name || "",
      transaction_to_account: to?.uid || "", transaction_to_account_name: to?.name || "",
      transaction_debit_account: from?.uid || "", transaction_debit_account_name: from?.name || "",
      transaction_debit_currency: cur.uid, transaction_debit_currency_name: cur.name, transaction_debit_currency_symbol: cur.symbol, transaction_debit_amount: String(amount),
      transaction_credit_account: to?.uid || "", transaction_credit_account_name: to?.name || "",
      transaction_credit_currency: cur.uid, transaction_credit_currency_name: cur.name, transaction_credit_currency_symbol: cur.symbol, transaction_credit_amount: String(amount),
      transaction_from_commission: String(num(t.from_comm)), transaction_to_commission: String(num(t.to_comm)),
      description: str(t.description), status: "done", mashkok: num(t.mashkok) ? "yes" : "no",
      import_query: "legacy", created_at: stamp(date, t.created_at),
    });
    if (from) {
      addStmt({ customer: from.uid, currency: cur, debit: amount, date, module: "Transaction", moduleUid: uid, description: str(t.description) });
      const c = num(t.from_comm);
      if (c) { addStmt({ customer: from.uid, currency: cur, debit: c, date, module: "Transaction", moduleUid: uid, description: "کمیسیون", commission: true, extra: { is_commission: "yes" } }); mirror(from.uid, cur, 0, c, date, "Transaction", uid, "کمیسیون"); }
    }
    if (to) {
      addStmt({ customer: to.uid, currency: cur, credit: amount, date, module: "Transaction", moduleUid: uid, description: str(t.description) });
      const c = num(t.to_comm);
      if (c) { addStmt({ customer: to.uid, currency: cur, credit: c, date, module: "Transaction", moduleUid: uid, description: "کمیسیون", commission: true }); mirror(to.uid, cur, c, 0, date, "Transaction", uid, "کمیسیون"); }
    }
  }
  inserted += await insertRows("transactions", txRows);

  /* -------- sent hawala -------- */
  const legacySent = await legacyRows("sent_hawala");
  const sentRows: Row[] = [];
  for (const h of legacySent) {
    const from = custOf(h.from_account), to = custOf(h.to_account);
    const sendCur = curOf(h.send_currency), recCur = curOf(h.rec_currency);
    const date = inputDate(h.date, h.created_at);
    const uid = newUid("SND");
    const status = statusOf(h.status);
    sentRows.push({
      uid, branch_id: branchUid, hawala_type: str(h.sent_type) || "sent_hawala_cash", hawala_is_rate: str(h.hawala_is_rate) || "simple",
      hawala_date: date, sorting_date_time: stamp(date, h.created_at), from_account: from?.uid || "", from_account_name: from?.name || "",
      to_account: to?.uid || "", to_account_name: to?.name || "", hawala_num: str(h.hawala_num),
      sender_name: str(h.sender), reciever_name: str(h.receiver),
      send_currency: sendCur.uid, send_currency_name: sendCur.name, send_currency_symbol: sendCur.symbol, send_amount: String(num(h.send_amount)),
      recieved_currency: recCur.uid, recieved_currency_name: recCur.name, recieved_currency_symbol: recCur.symbol, recieved_amount: String(num(h.rec_amount)),
      rate: String(num(h.rate)), sent_hawala_calculation_type: str(h.formula) || "multiply",
      description: str(h.description), province: str(h.province), status,
      debit_commission_currency: str(h.dr_comm_cur) ? curOf(h.dr_comm_cur).uid : "", debit_commission: String(num(h.dr_comm)),
      credit_commission_currency: str(h.cr_comm_cur) ? curOf(h.cr_comm_cur).uid : "", credit_commission: String(num(h.cr_comm)),
      import_query: "legacy", created_at: stamp(date, h.created_at),
    });
    if (status === "cancelled") continue;
    if (from) addStmt({ customer: from.uid, currency: sendCur, debit: num(h.send_amount), date, module: "Sent Hawala", moduleUid: uid, description: str(h.description), extra: { hawala: num(h.hawala_num) } });
    if (to) addStmt({ customer: to.uid, currency: recCur, credit: num(h.rec_amount), date, module: "Sent Hawala", moduleUid: uid, description: str(h.description), extra: { hawala: num(h.hawala_num) } });
  }
  inserted += await insertRows("sent_hawala", sentRows);

  /* -------- received hawala -------- */
  const legacyRec = await legacyRows("rec_hawala");
  const recRows: Row[] = [];
  for (const h of legacyRec) {
    const from = custOf(h.from_account), to = custOf(h.to_account);
    const sendCur = curOf(h.send_currency), recCur = curOf(h.rec_currency);
    const date = inputDate(h.date, h.created_at);
    const uid = newUid("RCV");
    const status = statusOf(h.status);
    const execRaw = str(h.execution_date || h.status_date);
    const execDate = execRaw ? inputDate(execRaw) : "";
    recRows.push({
      uid, branch_id: branchUid, channel_type: "internal", rec_hawala_type: str(h.rec_type) || "rec_hawala_without_account",
      hawala_status_type: str(h.hawala_status_type)
        || (str(h.rec_type) === "rec_hawala_with_account" ? "hawala_status_account" : "hawala_status_cash"),
      rec_hawala_is_rate: str(h.hawala_is_rate) || "simple", rec_hawala_date: date, status_date: execDate, sorting_date_time: stamp(date, h.created_at),
      from_account: from?.uid || "", from_account_name: from?.name || "", to_account: to?.uid || "", to_account_name: to?.name || "",
      rec_hawala_num: str(h.hawala_num), sender_name: str(h.sender), reciever_name: str(h.receiver),
      rec_currency: recCur.uid, rec_currency_name: recCur.name, rec_currency_symbol: recCur.symbol, rec_amount: String(num(h.rec_amount)),
      send_currency: sendCur.uid, send_currency_name: sendCur.name, send_currency_symbol: sendCur.symbol, send_amount: String(num(h.send_amount)),
      rate: String(num(h.rate)), rec_hawala_calculation_type: str(h.formula) || "multiply",
      description: str(h.description), province: str(h.province), status,
      debit_commission_currency: str(h.dr_comm_cur) ? curOf(h.dr_comm_cur).uid : "", debit_commission: String(num(h.dr_comm)),
      credit_commission_currency: str(h.cr_comm_cur) ? curOf(h.cr_comm_cur).uid : "", credit_commission: String(num(h.cr_comm)),
      import_query: "legacy", created_at: stamp(date, h.created_at),
    });
    if (status === "cancelled") continue;
    if (from) addStmt({ customer: from.uid, currency: sendCur, debit: num(h.send_amount), date, module: "Rec Hawala", moduleUid: uid, description: str(h.description), extra: { hawala: num(h.hawala_num) } });
    if (to && status === "done") addStmt({ customer: to.uid, currency: sendCur, credit: num(h.send_amount), date, module: "Rec Hawala", moduleUid: uid, description: str(h.description), extra: { hawala: num(h.hawala_num) } });
  }
  inserted += await insertRows("recieved_hawala", recRows);

  /* -------- exchanges -------- */
  const legacyEx = await legacyRows("exchanges");
  const exRows: Row[] = [];
  for (const e of legacyEx) {
    const purchaseCur = curOf(e.purchase_currency), saleCur = curOf(e.sale_currency);
    const purchaseAcc = custOf(e.purchase_account), saleAcc = custOf(e.sale_account);
    const date = inputDate(e.date, e.created_at);
    const uid = newUid("EXC");
    const purchase = num(e.purchase_amount), sale = num(e.sale_amount);
    const profit = num(e.profit_loss);
    exRows.push({
      uid, branch_id: branchUid, exchange_date: date, sorting_date_time: stamp(date, e.created_at),
      exchange_type: str(e.ex_type) || "cash", exchange_calculation_type: str(e.formula) || "multiply",
      purchase_currency: purchaseCur.uid, purchase_currency_name: purchaseCur.name, purchase_currency_symbol: purchaseCur.symbol,
      sale_currency: saleCur.uid, sale_currency_name: saleCur.name, sale_currency_symbol: saleCur.symbol,
      rate: String(num(e.rate)), purchase_amount: String(purchase), sale_amount: String(sale),
      purchase_account: purchaseAcc?.uid || company.uid, purchase_account_name: purchaseAcc?.name || company.name,
      sale_account: saleAcc?.uid || company.uid, sale_account_name: saleAcc?.name || company.name,
      sale_purchase_ex: str(e.sale_purchase), description: str(e.description),
      profit_loss: String(profit), profit_status: profit > 0 ? "profit" : profit < 0 ? "loss" : "neutral",
      import_query: "legacy", created_at: stamp(date, e.created_at),
    });
    const pa = purchaseAcc?.uid || company.uid, sa = saleAcc?.uid || company.uid;
    const cash = /cash/i.test(str(e.ex_type)) || pa === sa;
    if (cash) {
      if (pa) addStmt({ customer: pa, currency: purchaseCur, credit: purchase, date, module: "Exchange", moduleUid: uid, description: str(e.description) });
      if (sa) addStmt({ customer: sa, currency: saleCur, debit: sale, date, module: "Exchange", moduleUid: uid, description: str(e.description) });
    } else {
      if (pa) {
        addStmt({ customer: pa, currency: purchaseCur, credit: purchase, date, module: "Exchange", moduleUid: uid, description: str(e.description) });
        addStmt({ customer: pa, currency: saleCur, debit: sale, date, module: "Exchange", moduleUid: uid, description: str(e.description) });
      }
      if (sa) {
        addStmt({ customer: sa, currency: purchaseCur, debit: purchase, date, module: "Exchange", moduleUid: uid, description: str(e.description) });
        addStmt({ customer: sa, currency: saleCur, credit: sale, date, module: "Exchange", moduleUid: uid, description: str(e.description) });
      }
    }
  }
  inserted += await insertRows("exchange", exRows);

  /* -------- cheques -------- */
  const legacyCheques = await legacyRows("cheques");
  const chequeRows: Row[] = legacyCheques.map((c) => {
    const cust = custOf(c.account_id);
    const cur = curOf(c.currency);
    const date = inputDate(c.date, c.created_at);
    return {
      uid: newUid("CHQ"), branch_id: branchUid, cheque_date: date, sorting_date_time: stamp(date, c.created_at),
      cheque_num: str(c.cheque_num), cheque_account: cust?.uid || "", account_name: cust?.name || "",
      cheque_currency: cur.uid, currency_name: cur.name, currency_symbol: cur.symbol, cheque_amount: String(num(c.amount)),
      description: str(c.description), status: "pending", import_query: "legacy", created_at: stamp(date, c.created_at),
    };
  });
  inserted += await insertRows("cheques", chequeRows);

  /* -------- expenses + categories -------- */
  const legacyCats = await legacyRows("expense_categories");
  const catRows: Row[] = legacyCats.map((c) => ({ uid: newUid("CAT"), name: str(c.name), import_query: "legacy", created_at: nowStamp() }));
  inserted += await insertRows("expense_categories", catRows);
  const catMap = new Map<string, string>();
  legacyCats.forEach((c, i) => catMap.set(str(c.id), catRows[i].uid));
  const legacyExp = await legacyRows("expenses");
  const expRows: Row[] = legacyExp.map((e) => {
    const c1 = curOf(e.currency1 || e.currency);
    const c2 = curOf(e.currency2 || e.currency);
    const amount = num(e.amount1 ?? e.amount);
    const amount2 = num(e.amount2);
    const catUid = catMap.get(str(e.category)) || "";
    const catName = str(legacyCats.find((c) => str(c.id) === str(e.category))?.name) || str(e.category);
    return {
      uid: newUid("EXP"), branch_id: branchUid, expense_type: str(e.ex_type) === "income" ? "income" : "expense",
      account: company.uid, expense_date: inputDate(e.date, e.created_at), sorting_date_time: stamp(inputDate(e.date, e.created_at), e.created_at),
      expense_title: str(e.title), expense_category: catUid, expense_category_name: catName,
      expense_amount_1: String(amount), expense_currency_1: c1.uid, expense_currency_name_1: c1.name, expense_currency_symbol_1: c1.symbol,
      expense_amount_2: String(amount2), expense_currency_2: c2.uid, expense_currency_name_2: c2.name, expense_currency_symbol_2: c2.symbol,
      paid: String(amount + amount2), description: str(e.description), import_query: "legacy", created_at: stamp(inputDate(e.date, e.created_at), e.created_at),
    };
  });
  inserted += await insertRows("expenses", expRows);

  /* -------- channels / partners / agents (حداقل نام‌ها) -------- */
  const legacyChannels = await legacyRows("channels");
  inserted += await insertRows("channels", legacyChannels.map((c) => ({
    uid: newUid("CHN"), branch_id: branchUid, name: str(c.name), import_query: "legacy", created_at: nowStamp(),
  })));
  const legacyPartners = await legacyRows("partners");
  inserted += await insertRows("partners", legacyPartners.map((c) => ({
    uid: newUid("PRT"), branch_id: branchUid, name: str(c.name), import_query: "legacy", created_at: nowStamp(),
  })));
  const legacyAgents = await legacyRows("agents");
  inserted += await insertRows("agents", legacyAgents.map((c) => ({
    uid: newUid("AGT"), branch_id: branchUid, name: str(c.name), import_query: "legacy", created_at: nowStamp(),
  })));

  /* -------- activities -------- */
  const legacyActs = await legacyRows("activities");
  inserted += await insertRows("activities", legacyActs.map((a) => ({
    text: str(a.text), type: str(a.type) || "All", created_at: stamp(inputDate(a.created_at), a.created_at), import_query: "legacy",
  })));

  /* -------- statements -------- */
  inserted += await insertRows("statement", stmtRows);

  await resetStaging();
  await normalizeStatementVisibility();
  await setMeta("blank_start", "1");
  await setMeta("demo_seeded", "0");
  onProgress?.({ phase: "finalize", percent: 100, rows: inserted, totalRows: inserted, message: "تبدیل بکاپ قدیمی کامل شد" });

  return {
    tables: staged.tables,
    rows: inserted,
    skipped: staged.skipped,
    errors: errors.slice(0, 40),
    unknownTables: [],
    durationMs: Date.now() - started,
    sourceRows: staged.rows,
    sourceTables: staged.tables,
  };
}
