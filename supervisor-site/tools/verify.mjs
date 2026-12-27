// آزمون مستقل داده: فایل data/balances.enc.js را می‌خواند و با قالب تعریف‌شده رمزگشایی می‌کند.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { webcrypto } from "node:crypto";
import assert from "node:assert/strict";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(resolve(root, "data/balances.enc.js"), "utf8");
const doc = new Function(src.replace("window.SARAFI_DATA =", "return ") )();
const json = JSON.parse(readFileSync(resolve(root, "data/balances.enc.json"), "utf8"));
assert.deepEqual(doc, json, "نسخه‌ی .js و .json باید یکسان باشند");
assert.equal(doc.format, "sarafi-supervisor-v1");

const b64 = (s) => Buffer.from(s, "base64");
async function open(pass) {
  const base = await webcrypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
  const key = await webcrypto.subtle.deriveKey(
    { name: "PBKDF2", salt: b64(doc.kdf.salt), iterations: doc.kdf.iterations, hash: doc.kdf.hash },
    base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const plain = await webcrypto.subtle.decrypt({ name: "AES-GCM", iv: b64(doc.cipher.iv) }, key, b64(doc.data));
  return JSON.parse(new TextDecoder().decode(plain));
}

const good = await open("demo-sample-2026");
assert.equal(good.customers.length, 25);
assert.ok(good.currencies.every((c) => c.code && c.name));
assert.ok(good.customers.every((c) => c.account && c.name && Array.isArray(c.balances)));
await assert.rejects(() => open("wrong-password-xx"));
console.log("OK: داده‌ی .js و .json یکسان؛ رمزگشایی درست؛ رمز غلط رد شد؛ مشتریان:", good.customers.length);
