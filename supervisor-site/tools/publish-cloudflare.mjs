#!/usr/bin/env node
// همگام‌سازی خودکار پوشهٔ سایت ناظران با Cloudflare Pages (بدون آپلود دستی).
//
// اجرا (ویندوز یا هر سیستمی با Node.js 18+):
//   Pages:   node tools/publish-cloudflare.mjs --folder "C:\...\sarafi-site" --project sarafi-supervisor
//   Worker:  node tools/publish-cloudflare.mjs --folder "C:\...\sarafi-site" --worker soltani
//
// متغیرهای محیطی (فقط روی همین کامپیوتر، هرگز در فایل یا مخزن):
//   CLOUDFLARE_API_TOKEN   توکن با دسترسی Account → Cloudflare Pages → Edit
//   CLOUDFLARE_ACCOUNT_ID  شناسهٔ حساب (از سمت راست صفحهٔ Workers & Pages)
//
// منطق:
//   - فقط وقتی آپلود می‌کند که data/balances.enc.json از آخرین آپلود تغییر کرده باشد
//     (اگر برنامهٔ صرافی بسته باشد، فایل تغییر نمی‌کند و آپلود بی‌دلیل انجام نمی‌شود).
//   - اگر index.html در پوشه نباشد، هیچ کاری نمی‌کند.
//   - توکن در خروجی چاپ نمی‌شود.
//   - --force یعنی آپلود حتی بدون تغییر.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const EXIT = { ok: 0, runtime: 1, usage: 2, folder: 3, env: 4 };
const COMPAT_DATE = "2026-01-01";

function parseArgs(argv) {
  const out = { folder: "", project: "", worker: "", force: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--folder") out.folder = argv[++i] ?? "";
    else if (a === "--project") out.project = argv[++i] ?? "";
    else if (a === "--worker") out.worker = argv[++i] ?? "";
    else if (a === "--force") out.force = true;
    else if (a === "--dry-run") out.dryRun = true;
  }
  return out;
}

function fail(code, message) {
  console.error(message);
  process.exit(code);
}

export function statePath() {
  return process.env.SARAFI_PUBLISH_STATE || join(homedir(), ".sarafi-supervisor-publish.json");
}

function readState() {
  try {
    return JSON.parse(readFileSync(statePath(), "utf8"));
  } catch {
    return {};
  }
}

function writeState(state) {
  const p = statePath();
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(state, null, 2) + "\n", "utf8");
}

function runWrangler(args) {
  return new Promise((resolveRun) => {
    // در ویندوز wrangler یک فایل .cmd است و برای اجرا به shell نیاز دارد.
    const cmd = process.env.SARAFI_WRANGLER || "wrangler";
    const child = spawn(cmd, args, {
      stdio: "inherit",
      shell: process.platform === "win32",
      env: process.env,
    });
    child.on("error", (err) => resolveRun({ code: 127, error: err }));
    child.on("exit", (code) => resolveRun({ code: code ?? 1 }));
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const target = opts.worker ? "worker" : "pages";
  if (!opts.folder || (target === "pages" && !opts.project)) {
    fail(EXIT.usage, "استفاده: --folder <پوشهٔ سایت> و یکی از --project <نام پروژهٔ Pages> یا --worker <نام Worker>");
  }
  const folder = resolve(opts.folder);
  if (!existsSync(join(folder, "index.html"))) {
    fail(EXIT.folder, "index.html در این پوشه پیدا نشد. پوشهٔ درست سایت ناظران را بدهید.");
  }
  const dataFile = join(folder, "data", "balances.enc.json");
  if (!existsSync(dataFile)) {
    fail(EXIT.folder, "data/balances.enc.json پیدا نشد. اول در برنامه همگام‌سازی کنید.");
  }
  if (!process.env.CLOUDFLARE_API_TOKEN) {
    fail(EXIT.env, "متغیر CLOUDFLARE_API_TOKEN تنظیم نشده است (توکن را در فایل ننویسید).");
  }
  if (!process.env.CLOUDFLARE_ACCOUNT_ID) {
    fail(EXIT.env, "متغیر CLOUDFLARE_ACCOUNT_ID تنظیم نشده است.");
  }
  if (existsSync(join(folder, "tools")) || existsSync(join(folder, ".git"))) {
    console.warn("هشدار: در پوشهٔ سایت پوشهٔ tools یا .git وجود دارد. فقط فایل‌های سایت را نگه دارید.");
  }

  const mtime = Math.floor(statSync(dataFile).mtimeMs);
  const state = readState();
  const targetKey = opts.worker || opts.project;
  if (!opts.force && state.folder === folder && state.mtime === mtime && state.target === targetKey) {
    console.log("داده از آخرین آپلود تغییری نکرده؛ آپلود انجام نشد.");
    process.exit(EXIT.ok);
  }

  // Worker (Static Assets): پوشه به‌عنوان دارایی‌های ایستا منتشر می‌شود.
  // Pages: پروژهٔ Direct Upload به‌روز می‌شود.
  const args = target === "worker"
    ? ["deploy", "--assets", folder, "--name", opts.worker, "--compatibility-date", COMPAT_DATE]
    : ["pages", "deploy", folder, "--project-name", opts.project];
  if (opts.dryRun) {
    console.log("dry-run:", process.env.SARAFI_WRANGLER || "wrangler", args.join(" "));
    process.exit(EXIT.ok);
  }

  console.log(`آپلود ${folder} به ${target === "worker" ? "Worker " + opts.worker : "پروژهٔ " + opts.project} ...`);
  const r = await runWrangler(args);
  if (r.error) {
    fail(EXIT.runtime, "Wrangler پیدا نشد. ابتدا Node.js و سپس `npm install -g wrangler` را اجرا کنید.");
  }
  if (r.code !== 0) {
    fail(EXIT.runtime, `آپلود ناموفق بود (کد ${r.code}). وضعیت قبلی تغییر نکرد؛ دوباره امتحان می‌شود.`);
  }
  writeState({ folder, mtime, uploadedAt: new Date().toISOString(), target: opts.worker || opts.project });
  console.log("آپلود انجام شد.");
  process.exit(EXIT.ok);
}

if (process.argv[1]?.endsWith("publish-cloudflare.mjs")) {
  main();
}
