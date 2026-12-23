#!/usr/bin/env node
/**
 * مدیر لایسنس آفلاین صرافی سلطانی
 * -------------------------------------------------
 * این ابزار یک برنامهٔ Node.js مستقل است (نه وب) و با همان یک جفت کلید دائمی
 * برای همهٔ نسخه‌های برنامه لایسنس می‌سازد. کلید خصوصی هرگز داخل برنامهٔ
 * صرافی قرار نمی‌گیرد؛ فقط کلید عمومی در خود برنامه است.
 *
 * اجرا:  node cli.mjs
 */
import { createPrivateKey, createPublicKey, randomBytes, sign, verify } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const ROOT = dirname(fileURLToPath(import.meta.url));
const KEYS = join(ROOT, "keys");
const PRIVATE_PEM = join(KEYS, "private.pem");
const PUBLIC_PEM = join(KEYS, "public.pem");
const PUBLIC_SPKI = join(KEYS, "public.spki.b64");
const OUT = join(ROOT, "licenses");
const REGISTRY = join(OUT, "registry.json");
const PRODUCT = "sarafi-soltani";
const rl = createInterface({ input, output });

function b64url(buf) { return Buffer.from(buf).toString("base64url"); }
function unb64url(s) { return Buffer.from(String(s), "base64url"); }
function nowIso() { return new Date().toISOString(); }
function ensureDirs() { mkdirSync(KEYS, { recursive: true }); mkdirSync(OUT, { recursive: true }); }
function readRegistry() {
  try { return JSON.parse(readFileSync(REGISTRY, "utf8")); }
  catch { return []; }
}
function saveRegistry(rows) { writeFileSync(REGISTRY, JSON.stringify(rows, null, 2) + "\n"); }
function fail(msg) { console.error(`\n✖ ${msg}\n`); process.exitCode = 1; }

function normalizeToken(text) {
  const raw = String(text || "").trim();
  if (!raw) throw new Error("متن لایسنس خالی است");
  if (raw.startsWith("{")) {
    const j = JSON.parse(raw);
    if (j.token) return String(j.token).trim();
    if (j.payload && j.signature) {
      return `v1.${b64url(Buffer.from(JSON.stringify(j.payload)))}.${j.signature}`;
    }
  }
  if (raw.startsWith("v1.")) return raw;
  throw new Error("قالب لایسنس شناخته نشد؛ فایل .license.txt یا توکن v1 را وارد کنید");
}

export function issueLicense(payloadInput, privateKey = createPrivateKey(readFileSync(PRIVATE_PEM))) {
  const payload = {
    v: 1,
    product: PRODUCT,
    id: payloadInput.id || `LIC-${Date.now().toString(36).toUpperCase()}-${randomBytes(2).toString("hex").toUpperCase()}`,
    licensee: String(payloadInput.licensee || "").trim(),
    org: String(payloadInput.org || "").trim(),
    edition: String(payloadInput.edition || "pro").trim(),
    issuedAt: nowIso(),
    expiresAt: payloadInput.expiresAt || null,
    machine: String(payloadInput.machine || "").trim() || null,
    features: Array.isArray(payloadInput.features) ? payloadInput.features : ["app"],
    note: String(payloadInput.note || "").trim(),
  };
  if (!payload.licensee) throw new Error("نام دارندهٔ لایسنس الزامی است");
  const body = Buffer.from(JSON.stringify(payload));
  const signature = sign("sha256", body, { key: privateKey, dsaEncoding: "ieee-p1363" });
  return { payload, signature: b64url(signature), token: `v1.${b64url(body)}.${b64url(signature)}` };
}

export function verifyToken(token, publicKey = createPublicKey(readFileSync(PUBLIC_PEM))) {
  const t = normalizeToken(token);
  const parts = t.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw new Error("قالب توکن لایسنس نامعتبر است");
  const body = unb64url(parts[1]);
  const sig = unb64url(parts[2]);
  if (!verify("sha256", body, { key: publicKey, dsaEncoding: "ieee-p1363" }, sig)) throw new Error("امضای لایسنس معتبر نیست");
  const payload = JSON.parse(body.toString("utf8"));
  if (payload.product !== PRODUCT) throw new Error("این لایسنس برای برنامهٔ دیگری صادر شده است");
  if (payload.expiresAt && Date.parse(payload.expiresAt) <= Date.now()) throw new Error("مدت لایسنس پایان یافته است");
  return payload;
}

function showPayload(p) {
  console.log("\n──────── مشخصات لایسنس ────────");
  console.log(`شناسه       : ${p.id}`);
  console.log(`دارنده      : ${p.licensee}`);
  console.log(`سازمان      : ${p.org || "—"}`);
  console.log(`ویرایش      : ${p.edition || "—"}`);
  console.log(`صادر        : ${p.issuedAt}`);
  console.log(`انقضا       : ${p.expiresAt || "دائمی"}`);
  console.log(`کد دستگاه   : ${p.machine || "بدون قید دستگاه"}`);
  console.log(`ویژگی‌ها    : ${(p.features || []).join(", ")}`);
  console.log("────────────────────────────────\n");
}

async function ask(question, def = "") {
  const a = (await rl.question(`${question}${def ? ` [${def}]` : ""}: `)).trim();
  return a || def;
}

async function interactiveIssue() {
  console.log("\n── صدور لایسنس تازه ──");
  const licensee = await ask("نام دارنده / مشتری");
  if (!licensee) { console.log("لغو شد؛ نام دارنده الزامی است."); return; }
  const org = await ask("نام سازمان/شرکت", "");
  const edition = await ask("ویرایش (pro/standard/owner)", "pro");
  const daysRaw = await ask("مدت اعتبار به روز (0 = دائمی)", "365");
  const days = Number(daysRaw);
  const expiresAt = days > 0 ? new Date(Date.now() + days * 86400000).toISOString() : null;
  const machine = await ask("کد دستگاه (خالی = بدون قید دستگاه)", "");
  const note = await ask("یادداشت", "");
  const issued = issueLicense({ licensee, org, edition, expiresAt, machine, note, features: ["app"] });
  const safe = licensee.replace(/[^\w\u0600-\u06FF-]+/g, "-").slice(0, 40);
  const base = `${issued.payload.id}-${safe}`;
  const tokenFile = join(OUT, `${base}.license.txt`);
  const jsonFile = join(OUT, `${base}.license.json`);
  writeFileSync(tokenFile, issued.token + "\n");
  writeFileSync(jsonFile, JSON.stringify({ token: issued.token, payload: issued.payload }, null, 2) + "\n");
  const reg = readRegistry();
  reg.push({ ...issued.payload, tokenFile, jsonFile });
  saveRegistry(reg);
  console.log("\n✔ لایسنس صادر شد.");
  showPayload(issued.payload);
  console.log(`فایل متنی : ${tokenFile}`);
  console.log(`فایل JSON : ${jsonFile}`);
  console.log("محتوای فایل متنی را در صفحهٔ فعال‌سازی برنامه بچسبانید.\n");
}

async function interactiveVerify() {
  const path = await ask("مسیر فایل لایسنس (.txt یا .json)");
  if (!path) return;
  try {
    const text = readFileSync(resolve(path), "utf8");
    const payload = verifyToken(text);
    console.log("\n✔ امضا معتبر است.");
    showPayload(payload);
  } catch (e) { fail(e.message); }
}

function listLicenses() {
  const rows = readRegistry();
  if (!rows.length) { console.log("\nهنوز لایسنس صادر نشده است.\n"); return; }
  console.log("\n── لایسنس‌های صادرشده ──");
  for (const r of rows) {
    console.log(`${r.id} | ${r.licensee} | ${r.expiresAt ? new Date(r.expiresAt).toLocaleDateString("fa-AF") : "دائمی"} | ${r.machine || "بدون قید"} | ${r.edition}`);
  }
  console.log("");
}

async function menu() {
  ensureDirs();
  console.log("\n╔══════════════════════════════════════╗");
  console.log("║   مدیر لایسنس صرافی سلطانی (آفلاین)  ║");
  console.log("╚══════════════════════════════════════╝");
  while (true) {
    console.log("۱) صدور لایسنس تازه");
    console.log("۲) بررسی/مشاهدهٔ لایسنس");
    console.log("۳) فهرست لایسنس‌ها");
    console.log("۴) نمایش کلید عمومی برنامه");
    console.log("۰) خروج");
    const choice = (await rl.question("\nانتخاب: ")).trim();
    if (choice === "0" || choice === "۰") break;
    if (choice === "1" || choice === "۱") await interactiveIssue();
    else if (choice === "2" || choice === "۲") await interactiveVerify();
    else if (choice === "3" || choice === "۳") listLicenses();
    else if (choice === "4" || choice === "۴") {
      if (existsSync(PUBLIC_SPKI)) console.log(`\nکلید عمومی (SPKI Base64):\n${readFileSync(PUBLIC_SPKI, "utf8").trim()}\n`);
      else fail("کلید عمومی پیدا نشد");
    } else console.log("گزینهٔ درست را انتخاب کنید.");
  }
}

const cmd = process.argv[2];
try {
  ensureDirs();
  if (!cmd || cmd === "menu" || cmd === "start") { await menu(); }
  else if (cmd === "issue") {
    const licensee = process.argv[3] !== undefined ? process.argv[3] : await ask("نام دارنده / مشتری");
    const days = Number(process.argv[4] !== undefined ? process.argv[4] : await ask("مدت اعتبار به روز (0 = دائمی)", "365"));
    const machine = process.argv[5] !== undefined ? process.argv[5] : await ask("کد دستگاه (خالی = بدون قید)", "");
    const org = process.argv[6] !== undefined ? process.argv[6] : await ask("سازمان", "");
    const expiresAt = days > 0 ? new Date(Date.now() + days * 86400000).toISOString() : null;
    const issued = issueLicense({ licensee, org, expiresAt, machine });
    const base = `${issued.payload.id}-${licensee.replace(/[^\w\u0600-\u06FF-]+/g, "-").slice(0, 40)}`;
    writeFileSync(join(OUT, `${base}.license.txt`), issued.token + "\n");
    writeFileSync(join(OUT, `${base}.license.json`), JSON.stringify({ token: issued.token, payload: issued.payload }, null, 2) + "\n");
    const reg = readRegistry(); reg.push({ ...issued.payload, tokenFile: join(OUT, `${base}.license.txt`), jsonFile: join(OUT, `${base}.license.json`) }); saveRegistry(reg);
    console.log(issued.token);
  }
  else if (cmd === "verify") {
    const path = process.argv[3];
    if (!path) throw new Error("مسیر فایل را بدهید: node cli.mjs verify <file>");
    const payload = verifyToken(readFileSync(resolve(path), "utf8"));
    showPayload(payload);
  }
  else if (cmd === "list") listLicenses();
  else if (cmd === "public") console.log(readFileSync(PUBLIC_SPKI, "utf8").trim());
  else if (cmd === "init") {
    if (existsSync(PRIVATE_PEM)) throw new Error("کلید خصوصی از قبل وجود دارد؛ برای جلوگیری از خرابی لایسنس‌ها آن را جایگزین نمی‌کنم");
    throw new Error("کلید دائمی این پروژه از قبل ساخته شده است؛ فایل keys/private.pem را از نسخهٔ امن خود بازیابی کنید");
  }
  else throw new Error("دستور ناشناخته: " + cmd);
} catch (e) {
  fail(e.message);
} finally {
  rl.close();
}
