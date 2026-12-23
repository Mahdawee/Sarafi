// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { all, installAdapter, run, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { importSqlDump } from "../src/db/sql-import";
import { customerList, hawalaList, journalList } from "../src/db/queries";
import { matchesSearch, normalizeSearchText, prepareSearch, searchSql } from "../src/lib/search";
import { isoToCalendar } from "../src/lib/jalali";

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

const statementSearchColumns = [
  "description", "module_name", "debit", "credit", "statement_date", "sorting_date_time",
  "currency", "currency_name", "currency_symbol", "entry_type", "sender", "receiver",
  "hawala", "send_amount", "rec_amount", "rate", "province", "module_details", "remarks",
  "uid", "cross_check_id", "link", "check_status",
];

describe("جستجوی یکدست اعداد و متن", () => {
  beforeAll(async () => {
    const SQL = await initSqlJs();
    await installAdapter(new NodeAdapter(new SQL.Database()));
    await importSqlDump(readFileSync(resolve(__dirname, "../../first.sql"), "utf8"), { replace: true });
    await run(`CREATE TABLE search_literal (v TEXT)`);
    await run(`INSERT INTO search_literal (v) VALUES ('100%'), ('100X'), ('a_b'), ('-476969.0')`);
  }, 60000);

  it("ارقام فارسی/عربی، ویرگول و فاصله را در جستجو یکسان می‌کند", () => {
    const s = prepareSearch("۸۱٬۰۹۶٬۲۳۵");
    expect(s?.compact).toBe("81096235");
    expect(prepareSearch("۸۱,۰۹۶,۲۳۵")?.compact).toBe("81096235");
    expect(normalizeSearchText("٠١٢")).toBe("012");
    expect(prepareSearch("   ")).toBeNull();
    expect(prepareSearch("۱۴۰۳/۰۱/۲۷")?.dateIso).toBe("2024-04-15");
    expect(prepareSearch("2024/04/15")?.dateIso).toBe("2024-04-15");
    expect(matchesSearch(["2024-04-15"], "۱۴۰۳/۰۱/۲۷")).toBe(true);
    expect(matchesSearch(["-476969.0"], "۴۷۶٬۹۶۹")).toBe(true);
    expect(prepareSearch("81,096,235.00")?.numericText).toBe("81096235");
    expect(matchesSearch(["81096235"], "81,096,235.00")).toBe(true);
    expect(prepareSearch("۰۰۱۲۳")?.numericText).toBe("123");
  });

  it("در استتمنت، مبلغ واقعی با ویرگول یا ارقام فارسی پیدا می‌شود", async () => {
    const row = (await all<any>(
      `SELECT customer, debit FROM statement WHERE debit='81096235' LIMIT 1`
    ))[0];
    expect(row).toBeTruthy();
    for (const q of ["81096235", "81,096,235", "۸۱٬۰۹۶٬۲۳۵"]) {
      const params: any[] = [row.customer];
      const clause = searchSql(statementSearchColumns, q, params);
      const found = await all<any>(
        `SELECT id, debit FROM statement WHERE customer=? AND (${clause}) LIMIT 5`, params
      );
      expect(found.some((r) => String(r.debit) === "81096235")).toBe(true);
    }
  });

  it("تاریخ شمسیِ نمایش‌داده‌شده در استتمنت هم پیدا می‌شود", async () => {
    const row = (await all<any>(`SELECT customer, statement_date FROM statement WHERE statement_date='2024-04-15' LIMIT 1`))[0];
    expect(row).toBeTruthy();
    const cal = isoToCalendar(row.statement_date)!;
    const jalali = `${cal.y}/${String(cal.m).padStart(2, "0")}/${String(cal.d).padStart(2, "0")}`;
    const params: any[] = [row.customer];
    const clause = searchSql(statementSearchColumns, jalali, params);
    const found = await all<any>(`SELECT id FROM statement WHERE customer=? AND (${clause}) LIMIT 5`, params);
    expect(found.length).toBeGreaterThan(0);
  });

  it("جستجوی ژورنال، حوالهٔ ارسالی/دریافتی و مشتری مبلغ و شماره را پیدا می‌کند", async () => {
    const journal = await journalList({ q: "13,400,700", pageSize: 5 });
    expect(journal.total).toBeGreaterThan(0);
    expect(journal.rows.some((r: any) => String(r.recieved_amount) === "13400700")).toBe(true);

    const sent = await all<any>(`SELECT send_amount FROM sent_hawala WHERE send_amount IS NOT NULL LIMIT 1`);
    if (sent[0]) {
      const q = Number(sent[0].send_amount).toLocaleString("en-US");
      const list = await hawalaList("sent", { q, pageSize: 5 });
      expect(list.total).toBeGreaterThan(0);
    }
    const rec = await all<any>(`SELECT rec_amount FROM recieved_hawala WHERE rec_amount IS NOT NULL LIMIT 1`);
    if (rec[0]) {
      const q = Number(rec[0].rec_amount).toLocaleString("en-US");
      const list = await hawalaList("rec", { q, pageSize: 5 });
      expect(list.total).toBeGreaterThan(0);
    }

    const customers = await customerList({ q: "123", pageSize: 10 });
    expect(customers.total).toBeGreaterThan(0);
    expect(customers.rows.some((r: any) => String(r.account) === "123")).toBe(true);
  });

  it("عدد منفی ذخیره‌شده و مبلغ با ویرگول پیدا می‌شود", async () => {
    const p: any[] = [];
    const clause = searchSql(["v"], "۴۷۶٬۹۶۹", p);
    const rows = await all<any>(`SELECT v FROM search_literal WHERE (${clause})`, p);
    expect(rows.map((r) => r.v)).toEqual(["-476969.0"]);
  });

  it("کاراکترهای % و _ را به‌عنوان متن معمولی جستجو می‌کند", async () => {
    const p: any[] = [];
    const clause = searchSql(["v"], "%", p);
    const rows = await all<any>(`SELECT v FROM search_literal WHERE (${clause})`, p);
    expect(rows.map((r) => r.v)).toEqual(["100%"]);

    const p2: any[] = [];
    const clause2 = searchSql(["v"], "_", p2);
    const rows2 = await all<any>(`SELECT v FROM search_literal WHERE (${clause2})`, p2);
    expect(rows2.map((r) => r.v)).toEqual(["a_b"]);
  });
});
