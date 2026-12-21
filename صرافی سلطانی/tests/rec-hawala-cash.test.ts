import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { installAdapter, run, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { isRecHawalaCash, isRecHawalaPassedToCustomer, receivedCashHawalas } from "../src/db/queries";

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

const insert = (uid: string, status: string, type: string, to: string | null, cancelled = "no", statusDate = "2026-07-20", recDate = "2026-07-18", statusType: string | null = null) =>
  run(`INSERT INTO recieved_hawala (uid,status,cancelled,rec_hawala_type,hawala_status_type,to_account,status_date,rec_hawala_date,send_currency,send_amount,rec_hawala_num)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [uid, status, cancelled, type, statusType, to, statusDate, recDate, "USD", "100", 1]);

describe("حوالهٔ دریافتی نقد در روزنامچه", () => {
  it("همهٔ حواله‌های نقدِ پاس‌شده با هر مبدا/مقصد می‌آیند؛ حسابی و نااجرا نمی‌آیند", async () => {
    await fresh();
    await insert("CASH-NULL", "passed", "rec_hawala_without_account", null);
    await insert("CASH-COMPANY", "passed", "rec_hawala_without_account", "COMP");
    await insert("ACCOUNT-CUSTOMER", "passed", "rec_hawala_with_account", "CUST");
    await insert("ACCOUNT-COMPANY", "passed", "rec_hawala_with_account", "COMP");
    await insert("ACCOUNT-NULL", "passed", "rec_hawala_with_account", null);
    await insert("TYPE-EMPTY-CUSTOMER", "passed", "", "CUST");
    await insert("CASH-PENDING", "pending", "rec_hawala_without_account", null);
    await insert("CASH-CANCELLED", "passed", "rec_hawala_without_account", null, "yes");
    await insert("CASH-CUSTOMER", "passed", "rec_hawala_without_account", "CUST");
    await insert("CASH-OTHER-DAY", "passed", "rec_hawala_without_account", null, "no", "2026-07-21", "2026-07-21");
    // در زمان اجرا نوعیت به «از حساب» عوض شده است؛ باید از روزنامچه حذف شود.
    await insert("CASH-CHANGED-TO-ACCOUNT", "passed", "rec_hawala_without_account", "CUST", "no", "2026-07-20", "2026-07-18", "hawala_status_account");
    // نوعیت اجرا «نقده» است؛ بر نوعیت ثبت اولیه مقدم می‌شود.
    await insert("ACCOUNT-CHANGED-TO-CASH", "passed", "rec_hawala_with_account", "CUST", "no", "2026-07-20", "2026-07-18", "hawala_status_cash");

    const all = await receivedCashHawalas("COMP");
    expect(all.map((r: any) => r.uid).sort()).toEqual(["ACCOUNT-CHANGED-TO-CASH", "CASH-COMPANY", "CASH-CUSTOMER", "CASH-NULL", "CASH-OTHER-DAY"]);

    const day = await receivedCashHawalas("COMP", "2026-07-20");
    expect(day.map((r: any) => r.uid).sort()).toEqual(["ACCOUNT-CHANGED-TO-CASH", "CASH-COMPANY", "CASH-CUSTOMER", "CASH-NULL"]);
    expect(isRecHawalaCash({ rec_hawala_type: "rec_hawala_without_account", to_account: "CUST" })).toBe(true);
    expect(isRecHawalaCash({ rec_hawala_type: "rec_hawala_with_account", to_account: "COMP" })).toBe(false);
    expect(isRecHawalaCash({ rec_hawala_type: "", to_account: "" })).toBe(true);
    expect(isRecHawalaCash({ rec_hawala_type: "", to_account: "COMP" })).toBe(false);
    expect(isRecHawalaCash({ rec_hawala_type: "rec_hawala_without_account", hawala_status_type: "hawala_status_account", to_account: "CUST" })).toBe(false);
    expect(isRecHawalaCash({ rec_hawala_type: "rec_hawala_with_account", hawala_status_type: "hawala_status_cash", to_account: "CUST" })).toBe(true);
    expect(isRecHawalaPassedToCustomer({ status: "passed", to_account: "CUST", rec_hawala_type: "rec_hawala_with_account" }, "COMP")).toBe(true);
    expect(isRecHawalaPassedToCustomer({ status: "passed", to_account: "CUST", rec_hawala_type: "rec_hawala_without_account" }, "COMP")).toBe(false);
    expect(isRecHawalaPassedToCustomer({ status: "passed", to_account: "CUST" }, "COMP")).toBe(true);
    expect(isRecHawalaPassedToCustomer({ status: "done", to_account: "COMP" }, "COMP")).toBe(false);
    expect(isRecHawalaPassedToCustomer({ status: "passed", to_account: "" }, "COMP")).toBe(false);
    expect(isRecHawalaPassedToCustomer({ status: "pending", to_account: "CUST" }, "COMP")).toBe(false);
  }, 60000);
});
