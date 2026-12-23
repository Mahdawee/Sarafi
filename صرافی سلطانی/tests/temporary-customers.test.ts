import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import {
  all, first, installAdapter, run, type RunResult, type SqlAdapter, type SqlValue,
} from "../src/db/database";
import { insertRow, uid } from "../src/db/util";
import { ensureSeed } from "../src/db/seed";
import { currencies, setOpeningBalance } from "../src/db/accounting";
import {
  archiveStaleTemporaryCustomers, findReusableTemporaryCustomer, mergeTemporaryCustomers,
  reopenTemporaryCustomer, temporaryIdentityError,
} from "../src/db/customerLifecycle";
import { customerList } from "../src/db/queries";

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

let seq = 0;
async function tempCustomer(over: Record<string, any> = {}) {
  seq += 1;
  const customerUid = uid("TMP");
  const account = 900000 + seq;
  await insertRow("customers", {
    uid: customerUid,
    firstname: over.firstname ?? `محمود${seq}`,
    lastname: over.lastname ?? "آزمون",
    phone: over.phone ?? `0700${String(seq).padStart(6, "0")}`,
    tazkira: over.tazkira ?? "",
    account,
    type: "customer",
    is_temporary: "yes",
    customer_type: "temporary",
    status: over.status ?? "active",
    created_at: over.created_at ?? "2020-01-01 00:00:00",
    branch_id: null,
  });
  return { uid: customerUid, account, ...over, firstname: over.firstname ?? `محمود${seq}`, lastname: over.lastname ?? "آزمون" };
}

describe("چرخهٔ عمر مشتریان متفرقه", () => {
  beforeAll(async () => {
    const SQL = await initSqlJs();
    await installAdapter(new NodeAdapter(new SQL.Database()));
    await ensureSeed();
  }, 60000);

  it("مشتری متفرقهٔ صفر و قدیمی آرشیو می‌شود، ولی تازه‌ساخته نه", async () => {
    const old = await tempCustomer();
    const fresh = await tempCustomer({ created_at: new Date().toISOString() });
    await archiveStaleTemporaryCustomers(60);
    const a = await first<any>(`SELECT status FROM customers WHERE uid=?`, [old.uid]);
    const b = await first<any>(`SELECT status FROM customers WHERE uid=?`, [fresh.uid]);
    expect(a?.status).toBe("archived");
    expect(b?.status).not.toBe("archived");
  });

  it("هویت را با تلیفون/تذکره می‌سنجد و دو محمود با تلیفون متفاوت را یکی نمی‌کند", async () => {
    const a = await tempCustomer({ firstname: "محمود", phone: "07001112222" });
    const b = await tempCustomer({ firstname: "محمود", phone: "07009998888" });
    const same = await findReusableTemporaryCustomer({ firstname: "محمود", lastname: "آزمون", phone: "0700 111 2222" });
    expect(same?.uid).toBe(a.uid);
    const other = await findReusableTemporaryCustomer({ firstname: "محمود", lastname: "آزمون", phone: "07009998888" });
    expect(other?.uid).toBe(b.uid);
    const samePhone = await findReusableTemporaryCustomer({ firstname: "محمود دیگر", lastname: "آزمون", phone: "07001112222" });
    expect(samePhone?.uid).toBe(a.uid);
    const byTazkira = await tempCustomer({ firstname: "محمود", phone: "", tazkira: "1401-1234" });
    const found = await findReusableTemporaryCustomer({ firstname: "نام متفاوت", lastname: "", tazkira: "14011234" });
    expect(found?.uid).toBe(byTazkira.uid);
    await run(`UPDATE customers SET status='archived' WHERE uid=?`, [a.uid]);
    const reopened = await reopenTemporaryCustomer(await first<any>(`SELECT * FROM customers WHERE uid=?`, [a.uid]));
    expect(reopened.status).toBe("active");
  });

  it("بدون تلیفون/تذکره، یادداشت یا آدرس هویت متفرقه را کامل می‌کند", async () => {
    expect(temporaryIdentityError({ firstname: "مشتری", lastname: "ناشناس" })).toBeTruthy();
    expect(temporaryIdentityError({ firstname: "مشتری", lastname: "ناشناس", notes: "از بازار" })).toBeNull();
    expect(temporaryIdentityError({ firstname: "مشتری", lastname: "ناشناس", address: "کابل" })).toBeNull();
    expect(temporaryIdentityError({ firstname: "مشتری", lastname: "ناشناس", phone: "07000000000" })).toBeNull();
  });

  it("حساب دائم با همان تلیفون بازاستفاده می‌شود و با بازکردن دوباره متفرقه نمی‌شود", async () => {
    seq += 1;
    const permanentUid = uid("PERM");
    await insertRow("customers", {
      uid: permanentUid, firstname: "احمد", lastname: "دائم", phone: "07007778888",
      account: 800000 + seq, type: "customer", is_temporary: "no", customer_type: "regular",
      status: "archived", created_at: "2024-01-01 00:00:00", branch_id: null,
    });
    const found = await findReusableTemporaryCustomer({ firstname: "احمد", lastname: "دائم", phone: "0700 777 8888" });
    expect(found?.uid).toBe(permanentUid);
    const reopened = await reopenTemporaryCustomer(found);
    expect(reopened.status).toBe("active");
    expect(reopened.is_temporary).toBe("no");
    const saved = await first<any>(`SELECT status, is_temporary FROM customers WHERE uid=?`, [permanentUid]);
    expect(saved?.status).toBe("active");
    expect(saved?.is_temporary).toBe("no");
    // حساب بانک/صرافی با تلیفون مشابه، هرگز به‌جای مشتری انتخاب نمی‌شود.
    const bankUid = uid("BANK");
    await insertRow("customers", {
      uid: bankUid, firstname: "بانک", lastname: "آزمون", phone: "07007778888",
      account: 700000 + seq, type: "bank", is_temporary: "no", customer_type: "regular",
      status: "active", created_at: "2024-01-01 00:00:00", branch_id: null,
    });
    const again = await findReusableTemporaryCustomer({ firstname: "بانک", lastname: "آزمون", phone: "07007778888" });
    expect(again?.uid).not.toBe(bankUid);
  });

  it("لیست دائمی متفرقه‌ها را نشان نمی‌دهد و تب متفرقه/آرشیو جدا کار می‌کند", async () => {
    const t = await tempCustomer({ created_at: new Date().toISOString() });
    const permanent = await customerList({ scope: "permanent", pageSize: 1000 });
    expect(permanent.rows.some((r: any) => r.uid === t.uid)).toBe(false);
    const temporary = await customerList({ scope: "temporary", pageSize: 1000 });
    expect(temporary.rows.some((r: any) => r.uid === t.uid)).toBe(true);
    await run(`UPDATE customers SET status='archived' WHERE uid=?`, [t.uid]);
    const archived = await customerList({ scope: "archived", pageSize: 1000 });
    expect(archived.rows.some((r: any) => r.uid === t.uid)).toBe(true);
  });

  it("ادغام، مانده را منتقل می‌کند، استیتمنت مبدأ را نگه می‌دارد و حساب را آرشیو می‌کند", async () => {
    const target = await tempCustomer({ firstname: "هدف", phone: "07003334444" });
    const source = await tempCustomer({ firstname: "مبدأ", phone: "07005556666" });
    const cs = await currencies();
    const usd = cs.find((c: any) => c.symbol === "USD" || c.name.includes("دالر")) || cs[0];
    await setOpeningBalance(target.uid, usd.uid, 100, 0, "2025-01-01");
    await setOpeningBalance(source.uid, usd.uid, 25, 0, "2025-01-01");
    const beforeSource = Number(await first<any>(`SELECT COUNT(*) AS n FROM statement WHERE customer=?`, [source.uid]).then((r: any) => r.n));
    const res = await mergeTemporaryCustomers(target.uid, source.uid);
    expect(res.moved).toBeGreaterThanOrEqual(1);
    const net = async (u: string) => Number((await first<any>(
      `SELECT SUM(CAST(debit AS REAL))-SUM(CAST(credit AS REAL)) AS n FROM statement WHERE customer=?`, [u]
    ))?.n || 0);
    expect(Math.abs(await net(source.uid))).toBeLessThan(0.01);
    expect(await net(target.uid)).toBeCloseTo(125, 2);
    const src = await first<any>(`SELECT status FROM customers WHERE uid=?`, [source.uid]);
    expect(src?.status).toBe("archived");
    const afterSource = Number((await first<any>(`SELECT COUNT(*) AS n FROM statement WHERE customer=?`, [source.uid]))?.n || 0);
    expect(afterSource).toBeGreaterThanOrEqual(beforeSource);
  });
});
