// آزمون منطق همگام‌سازی با Wrangler ساختگی (بدون اینترنت و بدون توکن واقعی).
// اجرا: node tools/publish-test.mjs
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, utimesSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, "publish-cloudflare.mjs");
const root = mkdtempSync(join(tmpdir(), "sarafi-pub-"));
const site = join(root, "site");
const bin = join(root, "fake-wrangler");
const log = join(root, "calls.log");
const state = join(root, "state.json");
mkdirSync(join(site, "data"), { recursive: true });
writeFileSync(join(site, "index.html"), "<!doctype html>");
writeFileSync(join(site, "data", "balances.enc.json"), "{}");
writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${log}"\nexit \${FAKE_CODE:-0}\n`);
chmodSync(bin, 0o755);

function run(extraEnv = {}, args = ["--folder", site, "--project", "sarafi-supervisor"], useToken = true) {
  const env = { ...process.env, SARAFI_WRANGLER: bin, SARAFI_PUBLISH_STATE: state, ...extraEnv };
  if (useToken) { env.CLOUDFLARE_API_TOKEN = "test-token-not-real"; env.CLOUDFLARE_ACCOUNT_ID = "acc123"; }
  else { delete env.CLOUDFLARE_API_TOKEN; }
  const r = spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []);

try {
  // ۱) بدون توکن: خطا، بدون آپلود، و توکن در خروجی نیست
  let r = run({}, undefined, false);
  assert.equal(r.code, 4);
  assert.match(r.out, /CLOUDFLARE_API_TOKEN/);
  assert.equal(calls().length, 0);

  // ۲) پوشهٔ بدون index.html
  const bad = join(root, "bad"); mkdirSync(bad);
  r = run({}, ["--folder", bad, "--project", "p"]);
  assert.equal(r.code, 3);

  // ۳) اولین اجرا: آپلود انجام می‌شود و توکن در خروجی نیست
  r = run();
  assert.equal(r.code, 0, r.out);
  assert.equal(calls().length, 1);
  assert.match(calls()[0], /pages deploy .* --project-name sarafi-supervisor/);
  assert.ok(!r.out.includes("test-token-not-real"));
  assert.ok(existsSync(state));

  // ۴) بدون تغییر فایل: آپلود تکراری نیست
  r = run();
  assert.equal(r.code, 0);
  assert.match(r.out, /تغییری نکرده/);
  assert.equal(calls().length, 1);

  // ۵) بعد از تغییر فایل: دوباره آپلود می‌شود
  const future = new Date(Date.now() + 60_000);
  utimesSync(join(site, "data", "balances.enc.json"), future, future);
  r = run();
  assert.equal(r.code, 0);
  assert.equal(calls().length, 2);

  // ۶) شکست Wrangler: کد خطا، و وضعیت قبلی تغییر نمی‌کند (تا آپلود بعدی دوباره امتحان شود)
  const before = readFileSync(state, "utf8");
  const later = new Date(Date.now() + 120_000);
  utimesSync(join(site, "data", "balances.enc.json"), later, later);
  r = run({ FAKE_CODE: "1" });
  assert.equal(r.code, 1);
  assert.equal(readFileSync(state, "utf8"), before);

  // ۷) --force حتی بدون تغییر آپلود می‌کند
  r = run({}, ["--folder", site, "--project", "sarafi-supervisor", "--force"]);
  assert.equal(r.code, 0);

  // ۸) حالت Worker: دستور deploy --assets با نام Worker
  const workerState = join(root, "state-worker.json");
  const w = spawnSync(process.execPath, [script, "--folder", site, "--worker", "soltani"], {
    env: { ...process.env, SARAFI_WRANGLER: bin, SARAFI_PUBLISH_STATE: workerState, CLOUDFLARE_API_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "a" },
    encoding: "utf8",
  });
  assert.equal(w.status, 0, (w.stdout || "") + (w.stderr || ""));
  assert.match(calls().at(-1), /^deploy --assets .* --name soltani --compatibility-date/);

  console.log("OK: توکن نبود، index نبود، اولین آپلود، بدون آپلود تکراری، آپلود بعد از تغییر، شکست Wrangler، و --force همه درست‌اند.");
} finally {
  rmSync(root, { recursive: true, force: true });
}
