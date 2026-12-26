// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { bumpDataVersion, installAdapter, run, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { balancesByCurrency } from "../src/db/queries";

/* آداپتور آزمون: مانند آداپتورهای واقعی، هر نوشتن نسخهٔ داده را بالا می‌برد. */
class CacheAdapter implements SqlAdapter {
  readonly kind = "browser" as const;
  constructor(private db: any) {}
  async all<T = any>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    const st = this.db.prepare(sql);
    try { if (params.length) st.bind(params as any[]); const out: T[] = []; while (st.step()) out.push(st.getAsObject() as T); return out; }
    finally { st.free(); }
  }
  async run(sql: string, params: SqlValue[] = []): Promise<RunResult> {
    bumpDataVersion();
    if (params.length) { const st = this.db.prepare(sql); try { st.bind(params as any[]); st.step(); } finally { st.free(); } }
    else this.db.run(sql);
    const r = this.db.exec("SELECT last_insert_rowid() AS id");
    return { changes: this.db.getRowsModified(), lastInsertRowid: r.length ? Number(r[0].values[0][0]) : 0 };
  }
  async exec(sql: string) { bumpDataVersion(); this.db.run(sql); }
  async begin() { bumpDataVersion(); this.db.run("BEGIN"); }
  async commit() { bumpDataVersion(); this.db.run("COMMIT"); }
  async rollback() { bumpDataVersion(); try { this.db.run("ROLLBACK"); } catch { /* noop */ } }
  async persist() {}
  async fileBytes() { return this.db.export(); }
  async close() { this.db.close(); }
}

describe("کش مانده‌ها (balancesByCurrency) — باطل‌سازی با نوشتن", () => {
  let SQL: any;
  beforeAll(async () => { SQL = await initSqlJs(); });

  it("بعد از نوشتن، مانده تازه برمی‌گردد و نتیجهٔ کش‌شده تغییر نمی‌کند", async () => {
    const adapter = new CacheAdapter(new SQL.Database());
    await installAdapter(adapter, true);
    await run(`INSERT INTO currencies (uid, name, symbol) VALUES ('cur1', 'AFN', 'AFN')`);

    const before = await balancesByCurrency({ customer: "c1" });
    expect(before.find((r) => r.uid === "cur1")?.debit ?? 0).toBe(0);

    await run(
      `INSERT INTO statement (uid, customer, currency, debit, credit) VALUES ('st1', 'c1', 'cur1', '100', '0')`
    );
    const after = await balancesByCurrency({ customer: "c1" });
    expect(after.find((r) => r.uid === "cur1")?.debit).toBe(100);

    // کپی برگردانده می‌شود: دست‌کاری نتیجه نباید کش را خراب کند
    after[0].debit = 999;
    const again = await balancesByCurrency({ customer: "c1" });
    expect(again.find((r) => r.uid === "cur1")?.debit).toBe(100);
  });

  it("کلیدهای مشتری جدا هستند", async () => {
    const adapter = new CacheAdapter(new SQL.Database());
    await installAdapter(adapter, true);
    await run(`INSERT INTO currencies (uid, name, symbol) VALUES ('cur1', 'AFN', 'AFN')`);
    await run(`INSERT INTO statement (uid, customer, currency, debit, credit) VALUES ('a', 'c1', 'cur1', '5', '0')`);
    await run(`INSERT INTO statement (uid, customer, currency, debit, credit) VALUES ('b', 'c2', 'cur1', '7', '0')`);
    const c1 = await balancesByCurrency({ customer: "c1" });
    const c2 = await balancesByCurrency({ customer: "c2" });
    expect(c1.find((r) => r.uid === "cur1")?.debit).toBe(5);
    expect(c2.find((r) => r.uid === "cur1")?.debit).toBe(7);
  });

  it("تعویض آداپتور کش قدیمی را بی‌اعتبار می‌کند", async () => {
    const first = new CacheAdapter(new SQL.Database());
    await installAdapter(first, true);
    await run(`INSERT INTO currencies (uid, name, symbol) VALUES ('cur1', 'AFN', 'AFN')`);
    await run(`INSERT INTO statement (uid, customer, currency, debit, credit) VALUES ('a', 'c9', 'cur1', '1', '0')`);
    expect((await balancesByCurrency({ customer: "c9" })).find((r) => r.uid === "cur1")?.debit).toBe(1);

    const second = new CacheAdapter(new SQL.Database());
    await installAdapter(second, true);
    await run(`INSERT INTO currencies (uid, name, symbol) VALUES ('cur1', 'AFN', 'AFN')`);
    await run(`INSERT INTO statement (uid, customer, currency, debit, credit) VALUES ('a', 'c9', 'cur1', '42', '0')`);
    expect((await balancesByCurrency({ customer: "c9" })).find((r) => r.uid === "cur1")?.debit).toBe(42);
  });
});
