import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { installAdapter, normalizeImportedDates, scalar, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { importSqlDump } from "../src/db/sql-import";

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

async function fresh() {
  const SQL = await initSqlJs();
  await installAdapter(new NodeAdapter(new SQL.Database()));
}

/** یک دامپ Mastersoft کوچک با تاریخ‌های بدون صفر ابتدایی، مثل 2026-7-20 */
function dump(rows: number): string {
  const values: string[] = [];
  for (let i = 0; i < rows; i++) {
    const debit = i % 2 === 0;
    values.push(`(${i + 1},'JRL${i + 1}','2026-7-20','2026-07-20 10:00:00','${debit ? "debit" : "credit"}','CUS1','مشتری',` +
      `'USD','${debit ? "100" : "0"}','USD','${debit ? "0" : "100"}','${debit ? "رفت" : "آمد"}')`);
  }
  return `CREATE TABLE journal (id int(11), uid varchar(100), journal_date varchar(100), sorting_date_time datetime, ` +
    `transaction_type varchar(100), account varchar(100), account_name varchar(100), paid_currency varchar(100), ` +
    `paid_amount varchar(100), recieved_currency varchar(100), recieved_amount varchar(100), description text);` +
    `\nINSERT INTO journal (id,uid,journal_date,sorting_date_time,transaction_type,account,account_name,paid_currency,paid_amount,recieved_currency,recieved_amount,description) VALUES ${values.join(",")};`;
}

describe("تاریخ‌های بکاپ Mastersoft", () => {
  it("همهٔ قیدهای بدهکار و بستانکارِ همان روز بعد از وارد‌سازی پیدا می‌شوند", async () => {
    await fresh();
    const res = await importSqlDump(dump(256), { replace: true });
    expect(res.errors).toEqual([]);
    expect(Number(await scalar(`SELECT COUNT(*) FROM journal WHERE journal_date='2026-07-20'`))).toBe(256);
    expect(Number(await scalar(`SELECT COUNT(*) FROM journal WHERE journal_date='2026-07-20' AND transaction_type='debit'`))).toBe(128);
    expect(Number(await scalar(`SELECT COUNT(*) FROM journal WHERE journal_date='2026-07-20' AND transaction_type='credit'`))).toBe(128);
    expect(Number(await scalar(`SELECT COUNT(*) FROM journal WHERE journal_date LIKE '____-_-%'`))).toBe(0);
    // همان شرطی که روزنامچه/دفتر نقدی در SQLite اجرا می‌کند: date('2026-7-20') = NULL است.
    expect(Number(await scalar(`SELECT COUNT(*) FROM journal WHERE date(journal_date) = '2026-07-20'`))).toBe(256);
    expect(Number(await scalar(`SELECT COUNT(*) FROM journal WHERE date(journal_date) = '2026-07-20' AND transaction_type='credit'`))).toBe(128);
    expect(Number(await scalar(`SELECT COUNT(*) FROM journal WHERE date(journal_date) >= '2026-07-01' AND date(journal_date) <= '2026-07-31'`))).toBe(256);
  }, 60000);

  it("دیتابیس موجود با تاریخ قدیمی هم در شروع برنامه اصلاح می‌شود", async () => {
    await fresh();
    await importSqlDump(`CREATE TABLE journal (id int(11), uid varchar(100), journal_date varchar(100), transaction_type varchar(100));` +
      `\nINSERT INTO journal (id,uid,journal_date,transaction_type) VALUES (1,'J1','2026-7-2','debit');`, { replace: true });
    await normalizeImportedDates();
    expect(String(await scalar(`SELECT journal_date FROM journal WHERE id=1`))).toBe("2026-07-02");
  }, 60000);
});
