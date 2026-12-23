import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import {
  first, installAdapter, type RunResult, type SqlAdapter, type SqlValue,
} from "../src/db/database";
import {
  changePassword, changeUsername, createUser, ensureDefaultAdmin, login,
} from "../src/db/auth";

/** آداپتور گره‌ای همانند tests/database.test.ts */
class NodeAdapter implements SqlAdapter {
  readonly kind = "browser" as const;
  constructor(private db: any) {}
  async all<T = any>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    const st = this.db.prepare(sql);
    try {
      if (params.length) st.bind(params as any[]);
      const out: T[] = [];
      while (st.step()) out.push(st.getAsObject() as T);
      return out;
    } finally { st.free(); }
  }
  async run(sql: string, params: SqlValue[] = []): Promise<RunResult> {
    if (params.length) {
      const st = this.db.prepare(sql);
      try { st.bind(params as any[]); st.step(); } finally { st.free(); }
    } else this.db.run(sql);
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

async function userIdOf(username: string): Promise<number> {
  const row = await first<{ id: number }>(`SELECT id FROM users WHERE username=?`, [username]);
  expect(row, `کاربر ${username} ساخته نشد`).toBeTruthy();
  return Number(row!.id);
}

describe("تغییر نام کاربری و رمز عبور", () => {
  beforeAll(async () => {
    const SQL = await initSqlJs();
    await installAdapter(new NodeAdapter(new SQL.Database()));
    await ensureDefaultAdmin();
    await createUser({ name: "کاربر آزمون", username: "tester1", password: "secret12", role: "manager" });
    await createUser({ name: "کاربر دوم", username: "tester3", password: "secret12", role: "manager" });
  });

  it("تغییر نام کاربری با ورود بعدی با نام جدید انجام می‌شود", async () => {
    const id = await userIdOf("tester1");
    await changeUsername(id, "tester2");
    expect((await login("tester1", "secret12")).ok).toBe(false);
    expect((await login("tester2", "secret12")).ok).toBe(true);
  });

  it("نام کاربری تکراری (حتی با حروف متفاوت) پذیرفته نمی‌شود", async () => {
    const id = await userIdOf("tester3");
    await expect(changeUsername(id, "TESTER2")).rejects.toThrow("این نام کاربری قبلاً وجود دارد");
    await expect(changeUsername(id, "tester2")).rejects.toThrow("این نام کاربری قبلاً وجود دارد");
  });

  it("نام کاربری که با نام کاربر دیگری یکی است رد می‌شود (گیج‌کنندهٔ ورود نباشد)", async () => {
    // نام «کاربر آزمون» متعلق به کاربر tester2 است؛ tester3 نباید آن را به‌عنوان username بردارد
    const id = await userIdOf("tester3");
    await expect(changeUsername(id, "کاربر آزمون")).rejects.toThrow("این نام کاربری قبلاً وجود دارد");
  });

  it("نام کاربری خالی پذیرفته نمی‌شود", async () => {
    const id = await userIdOf("tester3");
    await expect(changeUsername(id, "   ")).rejects.toThrow("نام کاربری ضروری است");
    await expect(changeUsername(id, "")).rejects.toThrow("نام کاربری ضروری است");
  });

  it("تغییر رمز عبور با رمز فعلی نادرست یا کوتاه انجام نمی‌شود", async () => {
    const id = await userIdOf("tester2");
    await expect(changePassword(id, "wrong-pass", "newpass1")).rejects.toThrow("رمز عبور فعلی نادرست است");
    await expect(changePassword(id, "secret12", "12345")).rejects.toThrow("حداقل ۶ حرف");
    await expect(changePassword(id, "secret12", "secret12")).rejects.toThrow("متفاوت باشد");
    // رمز دست‌نخورده می‌ماند
    expect((await login("tester2", "secret12")).ok).toBe(true);
  });

  it("تغییر رمز عبور با موفقیت رمز جدید را فعال می‌کند", async () => {
    const id = await userIdOf("tester2");
    await changePassword(id, "secret12", "newpass1");
    expect((await login("tester2", "secret12")).ok).toBe(false);
    expect((await login("tester2", "newpass1")).ok).toBe(true);
  });

  it("رمز عبور کاربر ناموجود رد می‌شود", async () => {
    await expect(changePassword(999999, "any-pass", "longenough")).rejects.toThrow("کاربر پیدا نشد");
  });

  it("ساخت کاربر با نام یا نام کاربری مبهم رد می‌شود اما نام نمایشی تکراری آزاد است", async () => {
    // username جدید با «نام» کاربر دیگری یکی شود → ورود گیج‌کننده می‌شود
    await expect(
      createUser({ name: "کاربر سوم", username: "کاربر آزمون", password: "secret12", role: "manager" })
    ).rejects.toThrow("این نام کاربری قبلاً وجود دارد");
    // name جدید با «نام کاربری» کاربر دیگری یکی شود
    await expect(
      createUser({ name: "tester2", username: "tester9", password: "secret12", role: "manager" })
    ).rejects.toThrow("این نام کاربری قبلاً وجود دارد");
    // نام نمایشیِ تکراری (اسم مشترک) مانعی ندارد
    await createUser({ name: "کاربر آزمون", username: "tester8", password: "secret12", role: "viewer" });
    expect((await login("tester8", "secret12")).ok).toBe(true);
  });
});
