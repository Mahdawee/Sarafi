import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { installAdapter, scalar, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { importSqlDump, importSqlFile } from "../src/db/sql-import";
import { buildSqlDump } from "../src/db/export";
import { receivedCashHawalas } from "../src/db/queries";

class NodeAdapter implements SqlAdapter {
  readonly kind = "browser" as const;
  constructor(private db: any) {}
  async all<T = any>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    const st = this.db.prepare(sql);
    try { if (params.length) st.bind(params as any[]); const out: T[] = []; while (st.step()) out.push(st.getAsObject() as T); return out; }
    finally { st.free(); }
  }
  async run(sql: string, params: SqlValue[] = []): Promise<RunResult> {
    if (params.length) { const st = this.db.prepare(sql); try { st.bind(params as any[]); st.step(); } finally { st.free(); } }
    else this.db.run(sql);
    const r = this.db.exec("SELECT last_insert_rowid() AS id");
    return { changes: this.db.getRowsModified(), lastInsertRowid: r.length ? Number(r[0].values[0][0]) : 0 };
  }
  async exec(sql: string) { this.db.run(sql); }
  async begin() { this.db.run("BEGIN"); }
  async commit() { this.db.run("COMMIT"); }
  async rollback() { try { this.db.run("ROLLBACK"); } catch { /* noop */ } }
  async persist() {}
  async fileBytes() { return this.db.export(); }
  async close() { this.db.close(); }
}

const dump = resolve(__dirname, "../../Base app/Sarafi2024-3-3/mastersoft.sql");

describe.skipIf(!existsSync(dump))("بکاپ کامل Mastersoft", () => {
  it("بدون خطا وارد می‌شود", async () => {
    const SQL = await initSqlJs();
    await installAdapter(new NodeAdapter(new SQL.Database()));
    const res = await importSqlDump(readFileSync(dump, "utf8"), { replace: true });
    console.log("mastersoft", { tables: res.tables, rows: res.rows, skipped: res.skipped, unknown: res.unknownTables, errors: res.errors.slice(0, 5) });
    expect(res.errors).toEqual([]);
    expect(res.tables).toBeGreaterThanOrEqual(40);
    expect(res.rows).toBeGreaterThan(1000);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement`))).toBeGreaterThan(0);
    expect(Number(await scalar(`SELECT COUNT(*) FROM customers`))).toBeGreaterThan(0);

    // حواله‌های دریافتی نقدِ اجراشده، حتی بدون to_account، باید در دخل/کیش باشند.
    const companyUid = String(await scalar(`SELECT uid FROM customers WHERE firstname='حساب' AND lastname='شرکت' LIMIT 1`));
    const cashRec = await receivedCashHawalas(companyUid);
    expect(cashRec.length).toBe(16);
    expect(cashRec.filter((r: any) => !r.to_account).length).toBe(15);
    expect(cashRec.every((r: any) => String(r.rec_hawala_type) === "rec_hawala_without_account")).toBe(true);

    // خروجی باید ستون‌های تازه را حفظ کند و دوباره قابل وارد شدن باشد
    const text = await (await buildSqlDump()).text();
    expect(text).toContain("debit_type");
    expect(text).toContain("partial");
    const again = await importSqlDump(text, { replace: true });
    expect(again.errors).toEqual([]);
    expect(Number(await scalar(`SELECT COUNT(*) FROM customers`))).toBeGreaterThan(0);
  }, 180000);

  it("همان بکاپ از مسیر فایل/جریان رابط کاربری هم بدون نقص وارد می‌شود", async () => {
    const SQL = await initSqlJs();
    await installAdapter(new NodeAdapter(new SQL.Database()));
    const file = new File([new Uint8Array(readFileSync(dump))], "mastersoft.sql", { type: "text/plain" });
    const res = await importSqlFile(file, { replace: true });
    expect(res.errors).toEqual([]);
    expect(res.rows).toBeGreaterThan(1000);
    expect(Number(await scalar(`SELECT COUNT(*) FROM customers`))).toBeGreaterThan(0);
    expect(Number(await scalar(`SELECT COUNT(*) FROM statement`))).toBeGreaterThan(0);
    expect(Number(await scalar(`SELECT COUNT(*) FROM journal WHERE journal_date LIKE '____-_-%'`))).toBe(0);
  }, 180000);
});
