import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { INDEXES, TABLES, sqliteDdl } from "../src/db/schema.generated";

/*
 * تست محافظ: هر رشتهٔ SQL ثابتِ پروژه باید روی اسکیمای واقعی کامپایل شود.
 * خطایی مثل «no such column» در زمان اجرا (فقط وقتی کاربر صفحه را باز می‌کند)
 * را همین‌جا، پیش از انتشار، می‌گیرد. رشته‌هایی که ${…} دارند کنار گذاشته می‌شوند.
 */

const SRC = resolve(__dirname, "../src");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && name !== "schema.generated.ts") out.push(p);
  }
  return out;
}

const DML = /^\s*(SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE)\b/i;

function staticSqlLiterals(): Array<{ file: string; sql: string }> {
  const found: Array<{ file: string; sql: string }> = [];
  for (const file of walk(SRC)) {
    const code = readFileSync(file, "utf8");
    const re = /`((?:[^`\\]|\\.)*)`/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(code))) {
      const raw = m[1];
      if (raw.includes("${")) continue;
      const sql = raw.replace(/\\`/g, "`").replace(/\\\\/g, "\\");
      if (DML.test(sql)) found.push({ file: file.slice(SRC.length + 1), sql });
    }
  }
  return found;
}

describe("SQL ثابت پروژه روی اسکیمای واقعی کامپایل می‌شود", () => {
  let db: any;

  beforeAll(async () => {
    const SQL = await initSqlJs();
    db = new SQL.Database();
    db.run("CREATE TABLE IF NOT EXISTS _soltani_meta (k TEXT PRIMARY KEY, v TEXT)"); // همان DDL ensureSchema
    for (const t of TABLES) db.run(sqliteDdl(t));
    for (const ix of INDEXES) db.run(ix);
  }, 60000);

  it("هیچ رشتهٔ SQL ثابتی به ستون یا جدول ناموجود اشاره نمی‌کند", () => {
    const literals = staticSqlLiterals();
    expect(literals.length).toBeGreaterThan(20);
    const failures: string[] = [];
    for (const { file, sql } of literals) {
      try {
        db.prepare(sql).free();
      } catch (e: any) {
        failures.push(`${file}: ${String(e?.message || e)} :: ${sql.replace(/\s+/g, " ").slice(0, 160)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("کوئری فهرست مشتریان روزنامچه (نام از firstname/lastname) معتبر است", () => {
    expect(() => db.prepare("SELECT uid, account, firstname, lastname, business_name FROM customers").free()).not.toThrow();
    expect(() => db.prepare("SELECT uid, name FROM customers").free()).toThrow(/no such column/i);
  });
});
