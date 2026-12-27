#!/usr/bin/env node
// همگام‌سازی داده‌های رمزشدهٔ بیلانس به مخزن GitHub (برای GitHub Pages).
//
// استفاده (روی کامپیوتر شما، با gh که قبلاً `gh auth login` شده):
//   node tools/publish-github.mjs --folder "C:\...\sarafi-site" [--force] [--dry-run]
//
// فقط دو فایل data/balances.enc.json و data/balances.enc.js را روی شاخهٔ
// arena/0ffe69f1-sarafi به‌روز می‌کند. workflow مربوط، سایت را منتشر می‌کند.
// آپلود فقط وقتی انجام می‌شود که فایل JSON تغییر کرده باشد (بر اساس mtime).
// هیچ توکنی در این فایل یا در state ذخیره نمی‌شود؛ احراز هویت با gh انجام می‌شود.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, statSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";

const EXIT = { ok: 0, runtime: 1, usage: 2, folder: 3, gh: 4 };
const REPO_PREFIX = "supervisor-site";
const FILES = ["data/balances.enc.json", "data/balances.enc.js"];

function fail(code, msg) {
  console.error(msg);
  process.exit(code);
}

function parseArgs(argv) {
  const out = { folder: "", repo: "Mahdawee/Sarafi", branch: "arena/0ffe69f1-sarafi", force: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--folder") out.folder = argv[++i] ?? "";
    else if (a === "--repo") out.repo = argv[++i] ?? "";
    else if (a === "--branch") out.branch = argv[++i] ?? "";
    else if (a === "--force") out.force = true;
    else if (a === "--dry-run") out.dryRun = true;
  }
  return out;
}

function stateFile() {
  return process.env.SARAFI_PUBLISH_STATE || join(homedir(), ".sarafi-supervisor-publish.json");
}

function readState() {
  try {
    return JSON.parse(readFileSync(stateFile(), "utf8"));
  } catch {
    return {};
  }
}

function writeState(state) {
  const f = stateFile();
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify(state, null, 2), "utf8");
}

function gh(args, input) {
  const bin = process.env.SARAFI_GH || "gh";
  return spawnSync(bin, args, { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
}

// دریافت sha فایل فعلی؛ اگر فایل وجود نداشته باشد، null برمی‌گرداند.
function currentSha(repo, branch, path) {
  const r = gh(["api", `repos/${repo}/contents/${REPO_PREFIX}/${path}?ref=${encodeURIComponent(branch)}`]);
  if (r.status === 0) {
    try {
      return JSON.parse(r.stdout).sha ?? null;
    } catch {
      return null;
    }
  }
  if (/404|Not Found/i.test((r.stderr || "") + (r.stdout || ""))) return null;
  throw new Error(`خواندن ${path} از GitHub ناموفق بود: ${(r.stderr || r.stdout || "").trim()}`);
}

function putFile(repo, branch, path, buffer, sha) {
  const body = {
    message: `supervisor: به‌روزرسانی ${path} (همگام‌سازی خودکار)`,
    content: buffer.toString("base64"),
    branch,
    ...(sha ? { sha } : {}),
  };
  const r = gh(["api", "-X", "PUT", `repos/${repo}/contents/${REPO_PREFIX}/${path}`, "--input", "-"], JSON.stringify(body));
  if (r.status !== 0) {
    throw new Error(`آپلود ${path} ناموفق بود: ${(r.stderr || r.stdout || "").trim()}`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.folder) fail(EXIT.usage, "استفاده: node tools/publish-github.mjs --folder <پوشهٔ سایت>");

  const folder = resolve(opts.folder);
  const jsonPath = join(folder, "data", "balances.enc.json");
  if (!existsSync(jsonPath)) fail(EXIT.folder, `فایل پیدا نشد: ${jsonPath}. ابتدا همگام‌سازی برنامه را اجرا کنید.`);

  const mtime = statSync(jsonPath).mtimeMs;
  const state = readState();
  const key = `${opts.repo}#${opts.branch}`;
  if (!opts.force && state.target === key && state.mtime === mtime) {
    console.log("تغییری نیست؛ آپلود انجام نشد.");
    process.exit(EXIT.ok);
  }

  if (opts.dryRun) {
    console.log(`dry-run: ${FILES.map((f) => join(folder, f)).join(", ")} → ${opts.repo}@${opts.branch}`);
    process.exit(EXIT.ok);
  }

  const auth = gh(["auth", "status"]);
  if (auth.status !== 0) fail(EXIT.gh, "gh وارد نشده است. یک‌بار `gh auth login` را اجرا کنید (توکن را در چت نفرستید).");

  console.log(`آپلود داده‌ها به ${opts.repo} روی شاخهٔ ${opts.branch} ...`);
  try {
    for (const f of FILES) {
      const local = join(folder, f);
      if (!existsSync(local)) throw new Error(`فایل پیدا نشد: ${local}`);
      const buf = readFileSync(local);
      const sha = currentSha(opts.repo, opts.branch, f);
      putFile(opts.repo, opts.branch, f, buf, sha);
      console.log(`  ✔ ${f}`);
    }
  } catch (err) {
    fail(EXIT.runtime, String(err.message || err));
  }

  writeState({ target: key, mtime, uploadedAt: new Date().toISOString() });
  console.log("آپلود انجام شد. workflow در GitHub Actions سایت را منتشر می‌کند.");
}

main();
