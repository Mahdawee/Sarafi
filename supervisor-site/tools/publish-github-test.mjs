#!/usr/bin/env node
// آزمون publish-github.mjs با gh جعلی (بدون دسترسی به GitHub).
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "publish-github.mjs");
const root = mkdtempSync(join(tmpdir(), "pubgh-"));
const log = join(root, "calls.log");
const bin = join(root, "gh.mjs");
const exists = join(root, "exists.flag"); // اگر وجود داشته باشد، GET موفق است و sha برمی‌گرداند

// gh جعلی: هر فراخوانی را ثبت می‌کند.
writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
let stdin = ""; try { stdin = readFileSync(0, "utf8"); } catch {}
appendFileSync(${JSON.stringify(log)}, args.join(" ") + "\\n");
if (args[0] === "auth") process.exit(0);
if (args[0] === "api" && !args.includes("-X")) {
  if (${JSON.stringify(exists)} && existsSync(${JSON.stringify(exists)})) { console.log(JSON.stringify({ sha: "abc123" })); process.exit(0); }
  console.error("gh: Not Found (HTTP 404)"); process.exit(1);
}
if (args[0] === "api" && args.includes("PUT")) {
  const body = JSON.parse(stdin);
  if (!body.content || body.branch !== "arena/0ffe69f1-sarafi") process.exit(7);
  console.log("{}"); process.exit(0);
}
process.exit(9);
`);
chmodSync(bin, 0o755);
const site = join(root, "site");
mkdirSync(join(site, "data"), { recursive: true });
writeFileSync(join(site, "data", "balances.enc.json"), '{"format":"sarafi-supervisor-v1"}');
writeFileSync(join(site, "data", "balances.enc.js"), "window.x=1;");
const state = join(root, "state.json");

function run(extra = []) {
  return spawnSync(process.execPath, [script, "--folder", site, ...extra], {
    env: { ...process.env, SARAFI_GH: bin, SARAFI_PUBLISH_STATE: state },
    encoding: "utf8",
  });
}
const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);

// ۱) اولین آپلود: هر دو فایل بدون sha ساخته می‌شوند
let r = run();
assert.equal(r.status, 0, r.stdout + r.stderr);
const puts1 = calls().filter((c) => c.includes("-X PUT"));
assert.equal(puts1.length, 2);
assert.ok(calls().some((c) => c.includes("contents/supervisor-site/data/balances.enc.json?ref=")));

// ۲) بدون تغییر: هیچ آپلودی
const before = calls().length;
r = run();
assert.equal(r.status, 0);
assert.match(r.stdout, /تغییری نیست/);
assert.equal(calls().length, before);

// ۳) تغییر فایل: آپلود مجدد با sha موجود
writeFileSync(exists, "1");
writeFileSync(join(site, "data", "balances.enc.json"), '{"format":"sarafi-supervisor-v1","n":2}');
const future = new Date(Date.now() + 60_000);
utimesSync(join(site, "data", "balances.enc.json"), future, future);
r = run();
assert.equal(r.status, 0, r.stdout + r.stderr);
assert.equal(calls().filter((c) => c.includes("-X PUT")).length, 4);

// ۴) خطای gh باید کد خروجی غیرصفر بدهد
writeFileSync(state, "{}");
r = spawnSync(process.execPath, [script, "--folder", join(root, "nope")], { env: { ...process.env, SARAFI_GH: bin, SARAFI_PUBLISH_STATE: state }, encoding: "utf8" });
assert.equal(r.status, 3);

// ۵) توکن در state نوشته نمی‌شود
assert.ok(!readFileSync(state, "utf8").match(/token|cfat_/i));

console.log("OK: publish-github: اولین آپلود، بدون تغییر، آپلود بعد از تغییر، پوشهٔ نامعتبر، و نبود توکن در state.");
