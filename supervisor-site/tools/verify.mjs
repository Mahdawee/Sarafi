// آزمون رمزگشایی: همان تابع decrypt فایل app.js را اجرا می‌کند (بدون مرورگر).
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const src = readFileSync(resolve(root, "app.js"), "utf8");
const start = src.indexOf("const enc = new TextEncoder()");
const end = src.indexOf("const fmt = ");
const body = src.slice(start, end);
const decrypt = new Function("crypto", "atob", `${body}; return decrypt;`)(globalThis.crypto, globalThis.atob);

const doc = JSON.parse(readFileSync(resolve(root, "data/balances.enc.json"), "utf8"));
assert.equal(doc.format, "sarafi-supervisor-v1");

const good = await decrypt(doc, "demo-sample-2026");
assert.ok(Array.isArray(good.customers) && good.customers.length === 25, "تعداد مشتریان نمونه");
assert.ok(good.currencies.every((c) => c.code && c.name), "ارزها کامل‌اند");
assert.ok(good.customers.every((c) => c.account && c.name), "مشتریان کامل‌اند");

await assert.rejects(() => decrypt(doc, "wrong-password-xx"), "رمز اشتباه باید رد شود");
console.log("OK: رمزگشایی درست؛ رمز اشتباه رد شد؛ مشتریان:", good.customers.length);
