/**
 * لایهٔ دادهٔ صرافی سلطانی
 * ------------------------------------------------------------------
 * • روی دسکتاپ/موبایل (Tauri): SQLite واقعی از طریق دستورهای بومی db_gate.rs
 * • روی مرورگر/وب (PWA و پیش‌نمایش): SQLite در حافظه با sql.js + ذخیره در IndexedDB
 * • ساختار جدول‌ها عیناً همان ساختار Mastersoft (first.sql) است.
 */
import { invoke } from "@tauri-apps/api/core";
import { TABLES, INDEXES, sqliteDdl, type TableDef } from "./schema.generated";

/* شمارندهٔ نسخهٔ داده: هر نوشتن/تعویض پایگاه‌داده آن را بالا می‌برد تا کش‌های
   محاسباتی (مثل مانده‌ها) خودکار باطل شوند. فقط افزایشی است و در دیتابیس ذخیره نمی‌شود. */
let dataVersion = 0;
export function bumpDataVersion(): void { dataVersion++; }
export function dataVersionNow(): number { return dataVersion; }
/* قرارداد یکنواخت: هر آداپتور نصب/بازشده، متدهای نوشتن‌اش نسخهٔ داده را بالا می‌برند،
   حتی اگر پیاده‌سازی آن آداپتور این کار را نکند (کش هرگز نتیجهٔ قدیمی نمی‌دهد). */
const WRITE_METHODS = ["run", "exec", "begin", "commit", "rollback"] as const;
function bumpOnWrite(a: SqlAdapter): void {
  const target = a as unknown as Record<string, unknown>;
  for (const m of WRITE_METHODS) {
    const orig = target[m];
    if (typeof orig !== "function" || (orig as any).__bumpsVersion) continue;
    const wrapped = (...args: unknown[]) => { bumpDataVersion(); return (orig as (...x: unknown[]) => unknown).apply(a, args); };
    (wrapped as any).__bumpsVersion = true;
    target[m] = wrapped;
  }
}

export type Row = Record<string, any>;
export type SqlValue = string | number | null | Uint8Array;

export interface RunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface SqlAdapter {
  readonly kind: "tauri" | "browser";
  /** تب دوم مرورگر فقط نمایشی است تا دو نسخهٔ حافظه‌ای روی هم ذخیره نشوند. */
  readonly readOnly?: boolean;
  all<T = Row>(sql: string, params?: SqlValue[]): Promise<T[]>;
  run(sql: string, params?: SqlValue[]): Promise<RunResult>;
  exec(sql: string): Promise<void>;
  begin(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  persist(): Promise<void>;
  fileBytes(): Promise<Uint8Array | null>;
  close(): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* sql.js (browser)                                                    */
/* ------------------------------------------------------------------ */

const IDB_NAME = "sarafi-soltani";
const IDB_STORE = "files";
const IDB_KEY = "database.sqlite";

function idbOpen(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key: string): Promise<Uint8Array | null> {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readonly");
    const req = tx.objectStore(IDB_STORE).get(key);
    req.onsuccess = () => resolve(req.result ? new Uint8Array(req.result) : null);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  });
}

async function idbPut(key: string, value: Uint8Array): Promise<void> {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(value, key);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => reject(tx.error);
  });
}

async function idbClear(): Promise<void> {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).clear();
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * قفل نویسندهٔ مرورگر: اولین تب قفل را برای عمر همان صفحه نگه می‌دارد و
 * تب‌های بعدی فقط نمایشی می‌شوند. پشتیبانی Web Locks در مرورگرهای مدرن
 * هست؛ در محیط‌های بدون آن، رفتار قبلی (نوشتن) حفظ می‌شود.
 */
async function acquireBrowserWriter(): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.locks) return true;
  try {
    return await new Promise<boolean>((resolve) => {
      navigator.locks!.request("sarafi-soltani.writer", { mode: "exclusive", ifAvailable: true }, (lock) => {
        if (!lock) { resolve(false); return; }
        resolve(true);
        return new Promise<void>(() => {});
      }).catch(() => resolve(true));
    });
  } catch { return true; }
}

class BrowserAdapter implements SqlAdapter {
  readonly kind = "browser" as const;
  readonly readOnly: boolean;
  private db: any;
  private saveTimer: any = null;
  private saving: Promise<void> | null = null;
  private dirty = false;

  constructor(db: any, readOnly = false) { this.db = db; this.readOnly = readOnly; }

  static async create(readOnly = false): Promise<BrowserAdapter> {
    const [{ default: initSqlJs }, wasmUrl] = await Promise.all([
      import("sql.js/dist/sql-wasm.js"),
      import("sql.js/dist/sql-wasm.wasm?url").then((m) => m.default),
    ]);
    const SQL = await initSqlJs({ locateFile: () => wasmUrl });
    const bytes = await idbGet(IDB_KEY);
    const db = bytes && bytes.length ? new SQL.Database(bytes) : new SQL.Database();
    // در وب، sql.js کل پایگاه‌داده را در حافظه نگه می‌دارد. اگر دو تب هم‌زمان
    // بنویسند، تب قدیمی می‌تواند کل فایل را با نسخهٔ کهنه بازنویسی کند. پس
    // تنها یک تب اجازهٔ نوشتن دارد؛ بقیهٔ تب‌ها فقط نمایشی‌اند.
    const webReadOnly = readOnly || !(await acquireBrowserWriter());
    const a = new BrowserAdapter(db, webReadOnly);
    a.execScript("PRAGMA journal_mode=MEMORY; PRAGMA foreign_keys=OFF;");
    return a;
  }

  private assertWritable() {
    if (this.readOnly) {
      throw new Error("این تب فقط برای نمایش است؛ تغییرات را در تب اصلی انجام دهید");
    }
  }

  private execScript(sql: string) {
    bumpDataVersion();
    this.db.run(sql);
  }

  async all<T = Row>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    try {
      if (params && params.length) stmt.bind(params as any[]);
      const out: T[] = [];
      while (stmt.step()) out.push(stmt.getAsObject() as T);
      return out;
    } finally {
      stmt.free();
    }
  }

  async run(sql: string, params: SqlValue[] = []): Promise<RunResult> {
    bumpDataVersion();
    this.assertWritable();
    if (params && params.length) {
      const stmt = this.db.prepare(sql);
      try { stmt.bind(params as any[]); stmt.step(); } finally { stmt.free(); }
    } else {
      this.db.run(sql);
    }
    const changes = this.db.getRowsModified();
    const r = this.db.exec("SELECT last_insert_rowid() AS id");
    const lastInsertRowid = r.length ? Number(r[0].values[0][0]) : 0;
    this.schedulePersist();
    return { changes, lastInsertRowid };
  }

  async exec(sql: string): Promise<void> { this.assertWritable(); this.execScript(sql); this.schedulePersist(); }
  async begin(): Promise<void> { this.assertWritable(); this.execScript("BEGIN"); }
  async commit(): Promise<void> { this.assertWritable(); this.execScript("COMMIT"); await this.persist(); }
  async rollback(): Promise<void> { this.execScript("ROLLBACK"); }

  async persist(): Promise<void> {
    if (this.readOnly) return;
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    if (this.saving) await this.saving;
    this.dirty = false;
    const bytes = this.db.export() as Uint8Array;
    this.saving = idbPut(IDB_KEY, bytes).finally(() => { this.saving = null; });
    await this.saving;
  }

  private schedulePersist() {
    this.dirty = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => { this.persist().catch(console.error); }, 400);
  }

  async fileBytes(): Promise<Uint8Array | null> {
    await this.persist();
    return this.db.export() as Uint8Array;
  }

  async close(): Promise<void> {
    if (this.dirty) await this.persist();
    this.db.close();
  }
}

/* ------------------------------------------------------------------ */
/* Tauri SQLite                                                        */
/* ------------------------------------------------------------------ */

class TauriAdapter implements SqlAdapter {
  readonly kind = "tauri" as const;
  readonly readOnly = false;
  private db: any;
  private restoreDepth = 0;
  /** همهٔ عملیات روی یک زنجیره اجرا می‌شوند تا دو کوئری هم‌زمان از
   *  فایل SQLite هم‌زمان استفاده نکنند و قفل نشود. */
  private opChain: Promise<any> = Promise.resolve();

  constructor(db: any) { this.db = db; }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(fn, fn);
    this.opChain = next.then(() => undefined, () => undefined);
    return next;
  }

  static async create(): Promise<TauriAdapter> {
    // اتصال، مسیر فایل و PRAGMAها در لایهٔ Rust (db_init) انجام می‌شود؛
    // وب‌ویو دیگر هیچ دسترسی مستقیمی به SQLite ندارد.
    await invoke("db_init");
    return new TauriAdapter(null);
  }

  /** عمق پرچم بازیابی بکاپ — توسط setRestoreMode نگهداری می‌شود. */
  setRestoreDepth(n: number): void {
    this.restoreDepth = Math.max(0, n);
  }

  private async invokeSelect(sql: string, params: SqlValue[]): Promise<any[]> {
    return await invoke<any[]>("db_select", { sql, params: params ?? [] });
  }

  private async invokeExecute(
    sql: string,
    params?: SqlValue[]
  ): Promise<{ rowsAffected: number; lastInsertId: number }> {
    bumpDataVersion();
    return await invoke<{ rowsAffected: number; lastInsertId: number }>("db_execute", {
      sql,
      params: params ?? [],
      restore: this.restoreDepth > 0,
    });
  }

  /**
   * اگر نمونهٔ دیگری از برنامه لحظه‌ای فایل SQLite را قفل کرده باشد،
   * عملیات را با تأخیر کوتاه دوباره تلاش می‌کنیم تا خطای «database is locked»
   * به کاربر نشان داده نشود. قفل‌های طولانی هم با busy_timeout مدیریت می‌شوند.
   */
  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    let last: any;
    for (let i = 0; i < 12; i++) {
      try { return await fn(); }
      catch (e: any) {
        last = e;
        const msg = String(e?.message || e).toLowerCase();
        if (!msg.includes("locked") && !msg.includes("busy")) throw e;
        await new Promise((r) => setTimeout(r, 250 + i * 250));
      }
    }
    throw last;
  }

  async all<T = Row>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    return await this.enqueue(() => this.withRetry<any>(() => this.invokeSelect(sql, params))) as T[];
  }

  async run(sql: string, params: SqlValue[] = []): Promise<RunResult> {
    const res = await this.enqueue(() => this.withRetry<any>(() => this.invokeExecute(sql, params)));
    return {
      changes: Number(res?.rowsAffected ?? 0),
      lastInsertRowid: Number(res?.lastInsertId ?? 0),
    };
  }

  async exec(sql: string): Promise<void> {
    await this.enqueue(() => this.withRetry(() => this.invokeExecute(sql, [])));
  }
  async begin(): Promise<void> {
    await this.enqueue(() => this.withRetry(() => this.invokeExecute("BEGIN IMMEDIATE")));
  }
  async commit(): Promise<void> {
    await this.enqueue(() => this.withRetry(() => this.invokeExecute("COMMIT")));
  }
  async rollback(): Promise<void> {
    await this.enqueue(() => this.withRetry(() => this.invokeExecute("ROLLBACK")));
  }
  async persist(): Promise<void> { /* SQLite خودش ذخیره می‌کند */ }

  async fileBytes(): Promise<Uint8Array | null> { return null; }
  async close(): Promise<void> { try { await invoke("db_close"); } catch { /* noop */ } }
}

/**
 * پرچم «بازیابی بکاپ» — مسیرهای بازگردانی SQL را علامت می‌زند تا گیت سقف
 * در لایهٔ Rust آن‌ها را رد کند (بازگردانی دادهٔ خودِ کاربر است).
 * شمارندهٔ تو در تو امن است: importSqlFile ممکن است importSqlStream را هم صدا بزند.
 */
let restoreDepth = 0;
export function setRestoreMode(on: boolean): void {
  restoreDepth = Math.max(0, restoreDepth + (on ? 1 : -1));
  if (adapter instanceof TauriAdapter) adapter.setRestoreDepth(restoreDepth);
}

/* ------------------------------------------------------------------ */
/* Singleton                                                           */
/* ------------------------------------------------------------------ */

export function isTauri(): boolean {
  return typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
}

let adapter: SqlAdapter | null = null;
let initPromise: Promise<SqlAdapter> | null = null;

let firstDatabaseOpen = true;
export async function initDatabase(onProgress?: (msg: string) => void): Promise<SqlAdapter> {
  if (adapter) return adapter;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    onProgress?.("آماده‌سازی موتور پایگاه‌داده…");
    const secondary = firstDatabaseOpen && typeof window !== "undefined"
      && new URLSearchParams(window.location.search).get("sarafi-tab") === "1";
    const a = isTauri() ? await TauriAdapter.create() : await BrowserAdapter.create(secondary);
    bumpOnWrite(a);
    adapter = a;
    // پنجرهٔ دوم در نخستین باز شدن از ساختار موجود استفاده می‌کند؛ اجرای
    // دوبارهٔ DDL/reconcile می‌تواند هنگام باز بودن تب اول قفل ایجاد کند.
    // بازیابی/جایگزینی پایگاه‌داده در همان پنجره همچنان schema را می‌سازد.
    if (!secondary && !a.readOnly) await ensureSchema(a, onProgress);
    firstDatabaseOpen = false;
    return a;
  })();
  try { return await initPromise; } catch (e) { initPromise = null; throw e; }
}

export function db(): SqlAdapter {
  if (!adapter) throw new Error("پایگاه‌داده هنوز آماده نیست");
  return adapter;
}

/** آیا این تب مرورگر فقط برای نمایش باز شده است؟ */
export function isDatabaseReadOnly(): boolean {
  return adapter?.readOnly === true;
}

/**
 * نصب یک آداپتور سفارشی (آزمون‌های Node یا محیط‌های میزبانی‌شده).
 * ساختار جدول‌ها به‌صورت خودکار بررسی/ساخته می‌شود.
 */
export async function installAdapter(a: SqlAdapter, ensure = true): Promise<SqlAdapter> {
  bumpDataVersion();
  bumpOnWrite(a);
  adapter = a;
  initPromise = null;
  if (ensure) await ensureSchema(a);
  return a;
}

/** فقط برای آزمون: بستن و آزاد کردن آداپتور */
export async function detachAdapter(): Promise<void> {
  bumpDataVersion();
  if (adapter) { try { await adapter.close(); } catch { /* noop */ } }
  adapter = null; initPromise = null;
}

export async function all<T = Row>(sql: string, params: SqlValue[] = []): Promise<T[]> {
  return db().all<T>(sql, params);
}

export async function first<T = Row>(sql: string, params: SqlValue[] = []): Promise<T | null> {
  const rows = await db().all<T>(sql, params);
  return rows.length ? rows[0] : null;
}

export async function scalar<T = any>(sql: string, params: SqlValue[] = []): Promise<T | null> {
  const row = await first<Row>(sql, params);
  if (!row) return null;
  const v = Object.values(row)[0];
  return (v ?? null) as T | null;
}

export async function run(sql: string, params: SqlValue[] = []): Promise<RunResult> {
  return db().run(sql, params);
}

/* ------------------------------------------------------------------ */
/* Schema                                                              */
/* ------------------------------------------------------------------ */

export const META_TABLE = "_soltani_meta";

async function ensureSchema(a: SqlAdapter, onProgress?: (m: string) => void) {
  onProgress?.("بررسی ساختار جدول‌ها…");
  await a.exec(`CREATE TABLE IF NOT EXISTS ${META_TABLE} (k TEXT PRIMARY KEY, v TEXT)`);

  for (const t of TABLES) {
    await a.exec(sqliteDdl(t));
    await reconcileColumns(a, t);
  }
  onProgress?.("ساخت ایندکس‌ها برای سرعت میلیونی…");
  for (const idx of INDEXES) {
    try { await a.exec(idx); } catch (e) { console.warn("index", idx, e); }
  }
  await a.exec("PRAGMA user_version=1");
  // اصلاح یک‌بارهٔ وضعیت نمایش استیتمنت: قیدهای افتتاحیه/مشتریِ مخفی در
  // بکاپ‌های قدیمی نباید کل گردش حساب را از چشم کاربر پنهان کنند.
  try { await applyStatementVisibility(a); } catch (e) { console.warn("statement visibility", e); }
  // بکاپ Mastersoft تاریخ ژورنال را به شکل 2026-7-20 ذخیره می‌کند؛ همهٔ
  // مقایسه‌های بازه‌ای برنامه بر قالب 2026-07-20 تکیه دارند. یک بار
  // همهٔ ستون‌های تاریخ/زمان را یکدست می‌کنیم تا آمد/رفت هر روز کامل باشد.
  onProgress?.("یکدست‌سازی تاریخ‌های بکاپ…");
  try { await normalizeDateColumns(a); } catch (e) { console.warn("date normalization", e); }
  await a.persist();
}

/**
 * قیدهای Opening Balance با مبلغ صفر را پنهان و قیدهای مشتری را — که در
 * بکاپ‌های Mastersoft با hide=yes آمده‌اند — نمایان می‌کند. فقط یک بار روی
 * هر پایگاه‌داده اجرا می‌شود؛ پنهان‌کردن دستی بعدی کاربر دست‌نخورده می‌ماند.
 */
async function applyStatementVisibility(a: SqlAdapter, force = false): Promise<void> {
  // دو نسخهٔ اصلاح داریم: v2 قیدهای قدیمی Mastersoft را که entry_type شان
  // «customer» است آشکار می‌کند. در بکاپ‌های واقعی دیده شده که بعضی قیدهای
  // مشتری entry_type خالی یا نامعتبر دارند و با v2 پنهان می‌مانند؛ v3
  // قیدهای مشتریِ دارای مبلغ را وقتی entry_type خالی است یا ماژول از
  // اسناد تجاری است آشکار می‌کند. ردیف‌های حساب شرکت (built_in/
  // is_safe_equalance) و مخفی‌کردن دستی سایر ماژول‌ها دست‌نخورده می‌مانند.
  const keyV2 = "statement_visibility_v2";
  const keyV3 = "statement_visibility_v3";
  try {
    const doneV2 = await a.all<{ v: string }>(`SELECT v FROM ${META_TABLE} WHERE k=?`, [keyV2]);
    if (force || doneV2[0]?.v !== "1") {
      await a.run(`UPDATE statement SET hide='yes'
        WHERE module_name='Opening Balance'
          AND COALESCE(CAST(debit AS REAL),0)=0 AND COALESCE(CAST(credit AS REAL),0)=0`);
      await a.run(`UPDATE statement SET hide='no'
        WHERE module_name='Opening Balance'
          AND (COALESCE(CAST(debit AS REAL),0)<>0 OR COALESCE(CAST(credit AS REAL),0)<>0)`);
      await a.run(`UPDATE statement SET hide='no'
        WHERE COALESCE(hide,'no')='yes' AND COALESCE(entry_type,'')='customer'
          AND (COALESCE(CAST(debit AS REAL),0)<>0 OR COALESCE(CAST(credit AS REAL),0)<>0)
          AND customer NOT IN (SELECT uid FROM customers WHERE COALESCE(built_in,'no')='yes')`);
      await a.run(`INSERT OR REPLACE INTO ${META_TABLE} (k,v) VALUES (?,?)`, [keyV2, "1"]);
    }
    const doneV3 = await a.all<{ v: string }>(`SELECT v FROM ${META_TABLE} WHERE k=?`, [keyV3]);
    if (force || doneV3[0]?.v !== "1") {
      await a.run(`UPDATE statement SET hide='no'
        WHERE COALESCE(hide,'no')='yes'
          AND (COALESCE(CAST(debit AS REAL),0)<>0 OR COALESCE(CAST(credit AS REAL),0)<>0)
          AND customer IN (
            SELECT uid FROM customers
            WHERE COALESCE(built_in,'no')<>'yes'
              AND COALESCE(is_safe_equalance,'no')<>'yes'
          )
          -- فقط ردیف‌هایی که entry_type شان خالی/ناقص است یا جزو اسناد
          -- تجاری‌اند آشکار می‌شوند؛ مخفی‌کردن دستیِ ژورنال/سایر ماژول‌ها
          -- (که entry_type= customer دارند) دست‌نخورده می‌ماند.
          AND (
            COALESCE(entry_type,'')=''
            OR LOWER(COALESCE(module_name,'')) IN
              ('sent hawala','rec hawala','transaction','exchange','cheque')
          )`);
      await a.run(`INSERT OR REPLACE INTO ${META_TABLE} (k,v) VALUES (?,?)`, [keyV3, "1"]);
    }
    await a.persist();
  } catch (e) {
    console.warn("applyStatementVisibility", e);
  }
}

/** اجرای دوبارهٔ اصلاح نمایش استیتمنت پس از وارد‌سازی بکاپ. */
export async function normalizeStatementVisibility(): Promise<void> {
  if (!adapter) return;
  await applyStatementVisibility(adapter, true);
}

/**
 * یکدست‌سازی ستون‌های تاریخ/زمان: 2026-7-20 و 2026-07-2 به 2026-07-20
 * تبدیل می‌شوند. بکاپ Mastersoft فقط تاریخ ژورنال را بدون صفرِ ابتدایی
 * ذخیره می‌کند؛ بدون این اصلاح، فیلتر «همان روز» هیچ قید ژورنالی را
 * برنمی‌گرداند و آمد/رفت نقدی هر روز ناقص می‌شود.
 */
export async function normalizeDateColumns(a: SqlAdapter = db(), force = false): Promise<number> {
  const key = "dates_normalized_v1";
  try {
    const done = await a.all<{ v: string }>(`SELECT v FROM ${META_TABLE} WHERE k=?`, [key]);
    if (!force && done[0]?.v === "1") return 0;
  } catch { /* جدول متا تازه ساخته می‌شود */ }

  let changed = 0;
  let failed = false;
  for (const t of TABLES) {
    for (const c of t.columns) {
      if (!/date|time/i.test(c.name) && !/^(date|datetime)/i.test(c.mysqlType || "")) continue;
      let values: Array<{ v: any }> = [];
      try {
        values = await a.all<{ v: any }>(
          `SELECT "${c.name}" AS v FROM "${t.name}"
           WHERE "${c.name}" LIKE '____-_-%' OR "${c.name}" LIKE '____-__-_-%'
           GROUP BY "${c.name}"`
        );
      } catch { failed = true; continue; }
      for (const row of values) {
        const raw = String(row.v ?? "");
        const m = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(.*)$/s);
        if (!m) continue;
        const next = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}${m[4]}`;
        if (next === raw) continue;
        try {
          const res = await a.run(`UPDATE "${t.name}" SET "${c.name}"=? WHERE "${c.name}"=?`, [next, raw]);
          changed += Number(res.changes || 0);
        } catch { failed = true; /* یک ستون خراب کل اصلاح را متوقف نکند */ }
      }
    }
  }
  if (!failed) {
    try {
      await a.run(`INSERT OR REPLACE INTO ${META_TABLE} (k,v) VALUES (?,?)`, [key, "1"]);
    } catch { /* noop */ }
  }
  if (changed) await a.persist();
  return changed;
}

/** اجرای دوبارهٔ یکدست‌سازی تاریخ‌ها پس از وارد‌سازی بکاپ. */
export async function normalizeImportedDates(): Promise<number> {
  if (!adapter) return 0;
  return normalizeDateColumns(adapter, true);
}

/** اگر بکاپ Mastersoft ستون تازه‌ای داشت، بدون از دست دادن داده اضافه می‌شود */
async function reconcileColumns(a: SqlAdapter, t: TableDef) {
  const info = await a.all<{ name: string }>(`PRAGMA table_info("${t.name}")`);
  const have = new Set(info.map((c) => c.name));
  for (const c of t.columns) {
    if (!have.has(c.name)) {
      await a.exec(`ALTER TABLE "${t.name}" ADD COLUMN "${c.name}" ${c.aff}`);
    }
  }
}

/** ستون‌های واقعی یک جدول (برای وارد کردن بکاپ با هر ترتیب/نسخه) */
export async function tableColumns(table: string): Promise<string[]> {
  const info = await all<{ name: string }>(`PRAGMA table_info("${table}")`);
  return info.map((c) => c.name);
}

export async function tableExists(table: string): Promise<boolean> {
  const n = await scalar<number>(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?`, [table]);
  return Number(n) > 0;
}

/* ------------------------------------------------------------------ */
/* Meta helpers                                                        */
/* ------------------------------------------------------------------ */

export async function getMeta(key: string): Promise<string | null> {
  try {
    const row = await first<{ v: string }>(`SELECT v FROM ${META_TABLE} WHERE k=?`, [key]);
    return row?.v ?? null;
  } catch { return null; }
}

export async function setMeta(key: string, value: string): Promise<void> {
  await run(`INSERT INTO ${META_TABLE}(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`, [key, value]);
}

/* ------------------------------------------------------------------ */
/* Transactions                                                        */
/* ------------------------------------------------------------------ */

let txChain: Promise<any> = Promise.resolve();

/**
 * تراکنش سریالی — عملیات نوشتن همزمان صف می‌شوند تا BEGIN تودرتو نشود.
 * عملیات داخل تراکنش باید از همین توابع استفاده کند (نه از نمونهٔ جدا).
 */
export async function acquireTxLock(): Promise<() => void> {
  const prev = txChain;
  let release!: () => void;
  txChain = new Promise<void>((r) => (release = r));
  await prev;
  return release;
}

export async function transaction<T>(fn: () => Promise<T>): Promise<T> {
  const prev = txChain;
  let release!: () => void;
  txChain = new Promise<void>((r) => (release = r));
  await prev;
  const a = db();
  try {
    await a.begin();
    const result = await fn();
    await a.commit();
    return result;
  } catch (e) {
    try { await a.rollback(); } catch { /* noop */ }
    throw e;
  } finally {
    release();
  }
}

/* ------------------------------------------------------------------ */
/* Reset / full database import                                        */
/* ------------------------------------------------------------------ */

export async function resetDatabase(): Promise<void> {
  bumpDataVersion();
  const a = db();
  await a.exec("PRAGMA foreign_keys=OFF");
  for (const t of [...TABLES].reverse()) {
    await a.exec(`DROP TABLE IF EXISTS "${t.name}"`);
  }
  await a.exec(`DROP TABLE IF EXISTS ${META_TABLE}`);
  try {
    const staging = await a.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '\\_legacy\\_%' ESCAPE '\\'`);
    for (const t of staging) await a.exec(`DROP TABLE IF EXISTS "${t.name}"`);
  } catch { /* optional */ }
  if (a.kind === "browser") await idbClear();
  await a.persist();
  await ensureSchema(a);
  // پس از «شروع از صفر» نباید داده‌های نمونه دوباره ساخته شوند
  await setMeta("blank_start", "1");
  await setMeta("demo_seeded", "0");
  // مهم: پرچم شروع خالی باید در همان IndexedDB ذخیره شود، وگرنه بار بعد دادهٔ نمونه برمی‌گردد
  await a.persist();
}

/** جایگزینی کامل فایل SQLite (فقط در مرورگر) */
export async function replaceWithSqliteFile(bytes: Uint8Array): Promise<void> {
  bumpDataVersion();
  if (isTauri()) throw new Error("در نسخهٔ نصبی، بکاپ .sql یا .db را از بخش تنظیمات بازیابی کنید");
  await idbPut(IDB_KEY, bytes);
  if (adapter) { try { await adapter.close(); } catch { /* noop */ } }
  adapter = null;
  initPromise = null;
  await initDatabase();
}

export async function databaseSize(): Promise<number> {
  const a = db();
  const bytes = await a.fileBytes();
  if (bytes) return bytes.byteLength;
  try {
    const pages = await scalar<number>("PRAGMA page_count");
    const size = await scalar<number>("PRAGMA page_size");
    return Number(pages) * Number(size);
  } catch { return 0; }
}
