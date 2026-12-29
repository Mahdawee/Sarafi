import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import {
  installAdapter, run, scalar, setMeta, type RunResult, type SqlAdapter, type SqlValue,
} from "../src/db/database";
import { assertQuota, isUnlimited, quotaStatus, quotaUsed, FREE_LIMITS } from "../src/license/quota";
import { clearOwnerActivation, makeOwnerActivation, saveOwnerActivation } from "../src/license/license";
import { insertRow, todaySql, uid } from "../src/db/util";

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

// در محیط node (vitest) localStorage وجود ندارد؛ برای مسیر لایسنس یک حافظهٔ ساده می‌سازیم.
const mem = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (mem.has(k) ? (mem.get(k) as string) : null),
  setItem: (k: string, v: string) => { mem.set(k, String(v)); },
  removeItem: (k: string) => { mem.delete(k); },
};

async function fresh() {
  const SQL = await initSqlJs();
  return installAdapter(new NodeAdapter(new SQL.Database()));
}

async function addCustomer(builtIn = "no"): Promise<number> {
  await insertRow("customers", {
    uid: uid("CUS"), firstname: "نام", lastname: "خانوادگی",
    account: Math.floor(Math.random() * 1_000_000), built_in: builtIn, status: "active",
  });
  return Number(await scalar<number>(`SELECT id FROM customers ORDER BY id DESC LIMIT 1`));
}

describe("سقف‌های نسخهٔ رایگان", () => {
  beforeAll(async () => { await fresh(); clearOwnerActivation(); });

  it("بدون لایسنس، سقف مشتری ۵ است و ردیف‌های سیستمی/نمونه حساب نمی‌شوند", async () => {
    expect(await isUnlimited()).toBe(false);
    expect(FREE_LIMITS.customers).toBe(5);

    // ۳ حساب سیستمی (built_in) و ۱ ردیف دادهٔ نمونه (demo_rows) خارج از مصرف‌اند.
    await addCustomer("yes");
    await addCustomer("yes");
    await addCustomer("yes");
    const demoId = await addCustomer();
    const realId = await addCustomer();
    await setMeta("demo_rows", JSON.stringify({ customers: [demoId] }));

    expect(await quotaUsed("customers")).toBe(1);
    await expect(assertQuota("customers")).resolves.toBeUndefined();
  });

  it("از سقف ۵ مشتری، ثبت جدید خطای فارسی می‌دهد", async () => {
    // مصرف واقعی الان ۱ است؛ تا ۵ پر می‌کنیم.
    await addCustomer();
    await addCustomer();
    await addCustomer();
    expect(await quotaUsed("customers")).toBe(4);
    await expect(assertQuota("customers")).resolves.toBeUndefined();
    await addCustomer();
    expect(await quotaUsed("customers")).toBe(5);
    await expect(assertQuota("customers")).rejects.toThrow(/سقف نسخهٔ آزمایشی/);
    // ویرایش/حذف مسدود نیست؛ فقط ثبتِ بیشتر.
    await expect(assertQuota("customers", 0)).resolves.toBeUndefined();
  });

  it("با کد owner همهٔ سقف‌ها برمی‌دارند", async () => {
    saveOwnerActivation(makeOwnerActivation());
    expect(await isUnlimited()).toBe(true);
    await expect(assertQuota("customers", 1000)).resolves.toBeUndefined();
    const statuses = await quotaStatus();
    expect(statuses).toHaveLength(6);
    expect(statuses.every((s) => s.unlimited)).toBe(true);
    clearOwnerActivation();
    expect(await isUnlimited()).toBe(false);
    await expect(assertQuota("customers", 1000)).rejects.toThrow(/سقف/);
  });

  it("سند جمع/بنام تا ۵۰ آزاد است و بعد مسدود می‌شود", async () => {
    expect(await quotaUsed("journal")).toBe(0);
    const date = todaySql();
    for (let i = 0; i < 49; i++) {
      await insertRow("journal", { uid: uid("JRL"), date, account: "1001", transType: "credit" });
    }
    expect(await quotaUsed("journal")).toBe(49);
    await expect(assertQuota("journal")).resolves.toBeUndefined();
    await insertRow("journal", { uid: uid("JRL"), date, account: "1001", transType: "credit" });
    expect(await quotaUsed("journal")).toBe(50);
    await expect(assertQuota("journal")).rejects.toThrow(/سند جمع\/بنام/);
    // ثبت دسته‌ای هم از سقف رد نمی‌شود.
    await expect(assertQuota("journal", 3)).rejects.toThrow(/سقف/);
  });

  it("حواله‌ها، انتقال و چک شمارش و سقف‌گذاری می‌شوند", async () => {
    const date = todaySql();
    await insertRow("sent_hawala", { uid: uid("SHW"), date, sender: "الف", receiver: "ب", sendAmount: 100 });
    await insertRow("recieved_hawala", { uid: uid("RHW"), date, sender: "الف", receiver: "ب", sendAmount: 100 });
    await insertRow("transactions", { uid: uid("TRX"), date, amount: 50 });
    await insertRow("cheques", { uid: uid("CHQ"), date, account: "1001", amount: 75 });
    expect(await quotaUsed("sent")).toBe(1);
    expect(await quotaUsed("received")).toBe(1);
    expect(await quotaUsed("transactions")).toBe(1);
    expect(await quotaUsed("cheques")).toBe(1);
    await expect(assertQuota("sent")).resolves.toBeUndefined();
    await expect(assertQuota("received")).resolves.toBeUndefined();
    await expect(assertQuota("transactions")).resolves.toBeUndefined();
    await expect(assertQuota("cheques")).resolves.toBeUndefined();
    // ثبت دسته‌ای بزرگ‌تر از باقی‌مانده مسدود می‌شود.
    await expect(assertQuota("sent", 60)).rejects.toThrow(/حواله ارسالی/);
    await expect(assertQuota("cheques", 60)).rejects.toThrow(/چک/);
  });

  it("پاک کردن demo_rows دادهٔ نمونه را جزو مصرف حساب می‌کند", async () => {
    await run(`DELETE FROM _soltani_meta WHERE k='demo_rows'`);
    const total = Number(await scalar<number>(`SELECT COUNT(*) FROM customers`));
    const builtIn = Number(await scalar<number>(`SELECT COUNT(*) FROM customers WHERE COALESCE(built_in,'no')='yes'`));
    expect(await quotaUsed("customers")).toBe(total - builtIn);
  });
});
