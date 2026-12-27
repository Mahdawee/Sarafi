// تولید داده‌ی «نمونه» (ساختگی) و رمزگذاری‌شده برای سایت ناظران.
// هیچ داده‌ی واقعی مشتری در این فایل نیست. نسخه‌ی واقعی (خروجی از برنامه) هنوز ساخته نشده است.
//
// اجرا:  node tools/make-sample.mjs <رمز-عبور>
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { webcrypto } from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, "..", "data", "balances.enc.json");
const passphrase = process.argv[2];
if (!passphrase || passphrase.length < 8) {
  console.error("رمز عبور لازم است (حداقل ۸ نویسه).");
  process.exit(1);
}

const ITER = 200000;
const enc = new TextEncoder();
const b64 = (buf) => Buffer.from(buf).toString("base64");

// داده‌ی ساختگی و قطعی (برای تکرارپذیری)
const currencies = [
  { code: "USD", name: "دالر", symbol: "$" },
  { code: "AFN", name: "افغانی", symbol: "؋" },
  { code: "EUR", name: "یورو", symbol: "€" },
];
let seed = 7;
const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
const customers = Array.from({ length: 25 }, (_, i) => {
  const balances = currencies
    .filter(() => rnd() > 0.35)
    .map((c) => ({
      code: c.code,
      // مثبت = بنام (مشتری بدهکار است)، منفی = جمع (مشتری طلبکار است)
      amount: Math.round((rnd() * 20000 - 8000) * 100) / 100,
    }));
  // هر پنجمین نمونه «متفرقه» است تا فیلتر متفرقه در آزمون دیده شود
  return { account: String(1001 + i), name: `مشتری نمونه ${i + 1}`, temporary: i % 5 === 4, balances };
});

const plain = JSON.stringify({ currencies, customers });

const salt = webcrypto.getRandomValues(new Uint8Array(16));
const iv = webcrypto.getRandomValues(new Uint8Array(12));
const baseKey = await webcrypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
const key = await webcrypto.subtle.deriveKey(
  { name: "PBKDF2", salt, iterations: ITER, hash: "SHA-256" },
  baseKey,
  { name: "AES-GCM", length: 256 },
  false,
  ["encrypt"]
);
const ct = await webcrypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(plain));

const doc = {
  format: "sarafi-supervisor-v1",
  sample: true, // نشانه‌ی داده‌ی نمونه؛ در داده‌ی واقعی false یا حذف می‌شود
  updated_at: new Date().toISOString(),
  kdf: { name: "PBKDF2", hash: "SHA-256", iterations: ITER, salt: b64(salt) },
  cipher: { name: "AES-GCM", iv: b64(iv) },
  data: b64(ct),
};
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(doc, null, 2) + "\n", "utf8");
// نسخه‌ی اسکریپتی همان داده، تا صفحه روی file:// (دوبار کلیک) هم کار کند.
const outJs = resolve(here, "..", "data", "balances.enc.js");
writeFileSync(outJs, "window.SARAFI_DATA = " + JSON.stringify(doc) + ";\n", "utf8");
console.log("نوشته شد:", out, "و", outJs, "| مشتریان نمونه:", customers.length);
