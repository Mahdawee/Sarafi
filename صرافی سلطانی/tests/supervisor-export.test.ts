// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { webcrypto } from "node:crypto";
import { all, installAdapter, type RunResult, type SqlAdapter, type SqlValue } from "../src/db/database";
import { importSqlDump } from "../src/db/sql-import";
import { customerBalances } from "../src/db/queries";
import { getCompany } from "../src/db/accounting";
import {
  buildSupervisorSnapshot, encryptSnapshot, renderSiteFiles, SUPERVISOR_ITERATIONS,
} from "../src/lib/supervisor";
import { joinPath, siteFilePath, publishSupervisorOnce, startAutoSync, isSupervisorSupported } from "../src/lib/supervisorPublisher";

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
    return { changes: this.db.getRowsModified(), lastInsertRowid: 0 };
  }
  async exec(sql: string) { this.db.run(sql); }
  async begin() { this.db.run("BEGIN"); }
  async commit() { this.db.run("COMMIT"); }
  async rollback() { try { this.db.run("ROLLBACK"); } catch { /* noop */ } }
  async persist() {}
  async fileBytes() { return this.db.export(); }
  async close() { this.db.close(); }
}

async function decrypt(doc: any, pass: string): Promise<any> {
  const b = (s: string) => Buffer.from(s, "base64");
  const base = await webcrypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
  const key = await webcrypto.subtle.deriveKey(
    { name: "PBKDF2", salt: b(doc.kdf.salt), iterations: doc.kdf.iterations, hash: doc.kdf.hash },
    base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const plain = await webcrypto.subtle.decrypt({ name: "AES-GCM", iv: b(doc.cipher.iv) }, key, b(doc.data));
  return JSON.parse(new TextDecoder().decode(plain));
}

describe("خروجی بیلانس برای سایت ناظران (با داده‌ی Mastersoft)", () => {
  let snapshot: any;
  let companyUid = "";

  beforeAll(async () => {
    const SQL = await initSqlJs();
    await installAdapter(new NodeAdapter(new SQL.Database()));
    await importSqlDump(readFileSync(resolve(__dirname, "../../first.sql"), "utf8"), { replace: true });
    companyUid = (await getCompany()).uid;
    snapshot = await buildSupervisorSnapshot(new Date("2026-12-27T05:00:00Z"));
  }, 120000);

  it("مانده‌ها دقیقاً با مانده‌ی محاسبه‌شده‌ی خود برنامه یکی هستند", async () => {
    expect(snapshot.customers.length).toBeGreaterThan(0);
    let checked = 0;
    for (const c of snapshot.customers.slice(0, 40)) {
      const row = (await all<any>(`SELECT uid FROM customers WHERE account=? LIMIT 1`, [Number(c.account)]))[0];
      if (!row) continue;
      const app = await customerBalances(String(row.uid));
      for (const b of c.balances) {
        const ref = app.find((r) => r.uid === b.code);
        expect(ref, `ارز ${b.code} برای ${c.account}`).toBeTruthy();
        expect(Math.abs((ref!.net) - b.amount)).toBeLessThan(0.01);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("همهٔ مشتریان (از جمله متفرقه) در خروجی‌اند؛ فقط حساب شرکت و حساب‌های سیستمی حذف می‌شوند", async () => {
    const systemRows = await all<any>(
      `SELECT account, uid FROM customers WHERE uid=? OR COALESCE(built_in,'no')='yes'`,
      [companyUid]
    );
    const systemAccounts = new Set(systemRows.map((r) => String(r.account ?? r.uid)));
    const out = new Set(snapshot.customers.map((c: any) => c.account));
    for (const a of systemAccounts) expect(out.has(a), `حساب سیستمی ${a} نباید باشد`).toBe(false);

    const expected = await all<any>(
      `SELECT COUNT(*) AS n FROM customers WHERE uid<>? AND COALESCE(built_in,'no')<>'yes'`,
      [companyUid]
    );
    expect(snapshot.customers.length).toBe(Number(expected[0].n));

    const temp = await all<any>(
      `SELECT COUNT(*) AS n FROM customers WHERE COALESCE(is_temporary,'no')='yes' AND uid<>? AND COALESCE(built_in,'no')<>'yes'`,
      [companyUid]
    );
    const tempInOut = snapshot.customers.filter((c: any) => c.temporary).length;
    expect(tempInOut).toBe(Number(temp[0].n));
  });

  it("هیچ فیلد حساسی در متن خروجی نیست", async () => {
    const json = JSON.stringify(snapshot);
    const sensitive = await all<any>(
      `SELECT phone, tazkira, password, username, card_number FROM customers WHERE COALESCE(phone,'')<>'' OR COALESCE(tazkira,'')<>'' OR COALESCE(password,'')<>'' LIMIT 25`
    );
    for (const r of sensitive) {
      for (const v of [r.phone, r.tazkira, r.password, r.card_number]) {
        if (v && String(v).length >= 4) expect(json.includes(String(v))).toBe(false);
      }
    }
    expect(json).not.toMatch(/"(phone|tazkira|password|username|card_number|uid)"/);
  });

  it("رمزنگاری با رمز درست باز می‌شود، با رمز غلط نه", async () => {
    const doc = await encryptSnapshot(snapshot, "test-pass-2026", new Date("2026-12-27T05:00:00Z"));
    expect(doc.format).toBe("sarafi-supervisor-v1");
    expect(doc.kdf.iterations).toBe(SUPERVISOR_ITERATIONS);
    expect(doc.sample).toBeUndefined();
    const back = await decrypt(doc, "test-pass-2026");
    expect(back).toEqual(JSON.parse(JSON.stringify(snapshot)));
    await expect(decrypt(doc, "wrong-pass-2026")).rejects.toBeTruthy();
  });

  it("رمز کوتاه رد می‌شود و فایل‌های سایت قابل اجرا هستند", async () => {
    await expect(encryptSnapshot(snapshot, "short")).rejects.toThrow();
    const doc = await encryptSnapshot(snapshot, "test-pass-2026");
    const { js, json } = renderSiteFiles(doc);
    expect(JSON.parse(json).format).toBe("sarafi-supervisor-v1");
    expect(js.startsWith("window.SARAFI_DATA = ")).toBe(true);
    expect(() => new Function(js)).not.toThrow();
  });

  it("مسیر فایل با جداکنندهٔ درست ساخته می‌شود", () => {
    expect(siteFilePath("/home/u/site", "balances.enc.js")).toBe("/home/u/site/data/balances.enc.js");
    expect(siteFilePath("C:\\site\\", "balances.enc.json")).toBe("C:\\site\\data\\balances.enc.json");
    expect(joinPath("C:\\site\\", "index.html")).toBe("C:\\site\\index.html");
  });

  it("خارج از دسکتاپ، زمان‌بند هیچ کاری نمی‌کند", async () => {
    expect(isSupervisorSupported()).toBe(false);
    expect(startAutoSync().ok).toBe(false);
    const r = await publishSupervisorOnce();
    expect(r.ok).toBe(false);
  });
});
