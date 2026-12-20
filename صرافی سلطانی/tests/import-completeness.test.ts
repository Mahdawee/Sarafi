import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { installAdapter, scalar, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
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

function rows(n: number, startId = 1, sameId = false) {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = sameId ? 1 : startId + i;
    out.push(`(${id},'C${startId + i}','نام ${startId + i}','متن; با (پرانتز) و \"نقل قول\" و \\'اپاستروف\\'')`);
  }
  return out;
}

describe("وارد‌سازی کامل و بدون گم‌شدن ردیف", () => {
  it("هزاران ردیف با id تکراری همه وارد می‌شوند و روی هم نمی‌افتند", async () => {
    await fresh();
    const values = rows(3000, 1, true).join(",\n");
    const dump = `CREATE TABLE customers (id int(11) NOT NULL AUTO_INCREMENT, uid varchar(100), firstname varchar(100), description longtext);
INSERT INTO customers (id,uid,firstname,description) VALUES ${values};`;
    const res = await importSqlDump(dump, { replace: true });
    expect(res.errors).toEqual([]);
    expect(res.rows).toBe(3000);
    expect(Number(await scalar("SELECT COUNT(*) FROM customers"))).toBe(3000);
    expect(Number(await scalar("SELECT COUNT(DISTINCT uid) FROM customers"))).toBe(3000);
    expect(Number(await scalar("SELECT COUNT(*) FROM customers WHERE description LIKE '%پرانتز%'"))).toBe(3000);
  }, 120000);

  it("حالت ادغام با uid به‌روزرسانی می‌کند و ردیف تکراری نمی‌سازد", async () => {
    await fresh();
    const base = `CREATE TABLE customers (id int(11), uid varchar(100), firstname varchar(100), description longtext);
INSERT INTO customers (id,uid,firstname,description) VALUES (1,'C1','اول','یک'),(2,'C2','دوم','دو');`;
    await importSqlDump(base, { replace: true });
    const merged = `INSERT INTO customers (id,uid,firstname,description) VALUES (1,'C1','اصلاح','سه'),(2,'C3','سوم','چهار');`;
    const res = await importSqlDump(merged, { replace: false });
    expect(res.errors).toEqual([]);
    expect(Number(await scalar("SELECT COUNT(*) FROM customers"))).toBe(3);
    expect(String(await scalar("SELECT firstname FROM customers WHERE uid='C1'"))).toBe("اصلاح");
    expect(Number(await scalar("SELECT COUNT(*) FROM customers WHERE uid='C2'"))).toBe(1);
  }, 60000);

  it("دستور INSERT ناقص را بدون وارد‌کردن نیمه‌کاره رد می‌کند", async () => {
    await fresh();
    const dump = `CREATE TABLE customers (id int(11), uid varchar(100), firstname varchar(100), description longtext);
INSERT INTO customers (id,uid,firstname,description) VALUES (1,'C1','یک',''),(2,'C2','دو');`;
    await expect(importSqlDump(dump, { replace: true })).rejects.toThrow(/ناقص/);
    expect(Number(await scalar("SELECT COUNT(*) FROM customers"))).toBe(0);
  }, 60000);
});
