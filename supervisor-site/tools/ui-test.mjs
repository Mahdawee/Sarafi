// آزمون رابط کاربری واقعی با jsdom (بدون مرورگر): ورود، خطای رمز، فهرست، جستجو، فیلتر، جزئیات.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { webcrypto } from "node:crypto";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const require = createRequire(resolve(root, "../صرافی سلطانی/package.json"));
const { JSDOM } = require("jsdom");

const html = readFileSync(resolve(root, "index.html"), "utf8");
const dataJs = readFileSync(resolve(root, "data/balances.enc.js"), "utf8");
const appJs = readFileSync(resolve(root, "app.js"), "utf8");
const page = html
  .replace('<script src="data/balances.enc.js"></script>', () => `<script>${dataJs}</script>`)
  .replace('<script src="app.js"></script>', () => `<script>${appJs}</script>`);

const dom = new JSDOM(page, {
  url: "https://supervisor.example/",
  runScripts: "dangerously",
  pretendToBeVisual: true,
  beforeParse(w) {
    Object.defineProperty(w, "crypto", { value: webcrypto, configurable: true });
    w.TextEncoder = TextEncoder;
    w.TextDecoder = TextDecoder;
  },
});
const { window } = dom;
const doc = window.document;
const $ = (id) => doc.getElementById(id);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await wait(25); }
  return false;
}

// ۱) صفحه‌ی ورود نمایش داده می‌شود
assert.ok(await until(() => !$("view-unlock").hidden), "صفحه‌ی ورود باید دیده شود");
assert.equal($("view-list").hidden, true);

// ۲) رمز غلط: پیام خطا و بدون ورود به فهرست
$("pass").value = "wrong-password-xx";
$("unlockForm").dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
assert.ok(await until(() => !$("unlockError").hidden), "پیام خطای رمز باید نمایش یابد");
assert.match($("unlockError").textContent, /رمز نادرست/);
assert.equal($("view-list").hidden, true, "با رمز غلط نباید فهرست باز شود");

// ۳) رمز درست: فهرست با ۲۵ مشتری
$("pass").value = "demo-sample-2026";
$("unlockForm").dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
assert.ok(await until(() => !$("view-list").hidden), "با رمز درست فهرست باید دیده شود");
const rowCount = () => $("rows").querySelectorAll("tr").length;
assert.equal(rowCount(), 25, "۲۵ مشتری نمونه");
assert.ok($("statCustomers").textContent.length > 0);
assert.ok($("ccyTotals").querySelectorAll(".ccy-row").length >= 1, "مجموع به تفکیک ارز");
assert.equal($("sampleBadge").hidden, false, "نشانه‌ی داده‌ی نمونه");

// ۴) جستجو بر اساس شماره حساب و نام
$("search").value = "1005";
$("search").dispatchEvent(new window.Event("input"));
assert.equal(rowCount(), 1, "جستجوی شماره حساب باید یک نتیجه بدهد");
$("search").value = "مشتری نمونه ۲";
$("search").dispatchEvent(new window.Event("input"));
assert.ok(rowCount() >= 1 && rowCount() <= 11, "جستجوی نام");
$("search").value = "";
$("search").dispatchEvent(new window.Event("input"));
assert.equal(rowCount(), 25);

// ۵) فقط بیلانس غیرصفر
$("onlyActive").checked = true;
$("onlyActive").dispatchEvent(new window.Event("change"));
const active = rowCount();
assert.ok(active > 0 && active <= 25, "فیلتر بیلانس غیرصفر");
$("onlyActive").checked = false;
$("onlyActive").dispatchEvent(new window.Event("change"));

// ۶) فیلتر ارز: فقط ردیف‌هایی که آن ارز دارند
const firstCode = $("ccyFilter").options[1].value;
$("ccyFilter").value = firstCode;
$("ccyFilter").dispatchEvent(new window.Event("change"));
assert.ok(rowCount() > 0, "فیلتر ارز نتیجه دارد");
$("ccyFilter").value = "";
$("ccyFilter").dispatchEvent(new window.Event("change"));

// ۷) جزئیات مشتری از طریق هش
window.location.hash = "#customer/1001";
assert.ok(await until(() => !$("view-detail").hidden), "صفحه‌ی جزئیات باید باز شود");
assert.equal($("detAccount").textContent, "1001");
assert.equal($("detCards").querySelectorAll(".ccy-card").length, 3, "یک کارت برای هر ارز");

// ۷ب) فیلتر متفرقه
$("onlyTemp").checked = true;
$("onlyTemp").dispatchEvent(new window.Event("change"));
const tempCount = rowCount();
assert.ok(tempCount > 0 && tempCount < 25, "فیلتر متفرقه باید زیرمجموعه‌ای برگرداند");
assert.ok($("rows").textContent.includes("متفرقه"), "برچسب متفرقه در فهرست");
$("onlyTemp").checked = false;
$("onlyTemp").dispatchEvent(new window.Event("change"));
assert.equal(rowCount(), 25);

// ۸) شماره حساب ناشناخته به فهرست برمی‌گردد
window.location.hash = "#customer/99999";
assert.ok(await until(() => !$("view-list").hidden), "حساب ناشناخته باید به فهرست برگردد");

// ۹) قفل کردن: بازگشت به ورود و پاک شدن داده از صفحه
$("lock").click();
assert.ok(await until(() => !$("view-unlock").hidden), "قفل باید به صفحه‌ی ورود برگرداند");
assert.equal($("rows").querySelectorAll("tr").length, 0, "داده پس از قفل نباید بماند");

window.close();
console.log("OK: ورود، خطای رمز، فهرست، جستجو، فیلتر ارز، جزئیات، و قفل همه سبز هستند.");
