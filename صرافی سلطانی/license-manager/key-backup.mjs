#!/usr/bin/env node
/**
 * پشتیبان‌گیری و بازیابی رمزگذاری‌شدهٔ کلید خصوصی لایسنس.
 *
 *   node key-backup.mjs backup  [private.pem] [backup.enc]
 *   node key-backup.mjs restore [backup.enc] [private.pem] [--force]
 *
 * قالب فایل با gui.py / license_core.py یکی است (scrypt + AES-256-GCM).
 * رمز را در محیط غیرتعاملی می‌توان با SARAFI_KEY_PASSPHRASE داد.
 */
import {
  createCipheriv, createDecipheriv, createPrivateKey, randomBytes, scryptSync,
} from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stdin as input, stdout as output } from "node:process";

const ROOT = dirname(fileURLToPath(import.meta.url));
const FORMAT = "sarafi-license-key-backup-v1";
const AAD = Buffer.from("sarafi-license-key-backup-v1");
const N = 2 ** 15, R = 8, P = 1;
const DEFAULT_PRIVATE = join(ROOT, "keys", "private.pem");
const DEFAULT_BACKUP = join(ROOT, "keys", "private-key-backup.enc");

function fail(msg) { console.error(`\n✖ ${msg}\n`); process.exitCode = 1; }

async function askHidden(question) {
  const env = process.env.SARAFI_KEY_PASSPHRASE;
  if (env !== undefined) return env;
  if (!input.isTTY) throw new Error("رمز را با متغیر SARAFI_KEY_PASSPHRASE بدهید (محیط غیرتعاملی)");
  return new Promise((resolvePromise) => {
    output.write(question);
    const wasRaw = Boolean(input.isRaw);
    input.setRawMode(true);
    input.resume();
    input.setEncoding("utf8");
    let value = "";
    const cleanup = () => {
      input.setRawMode(wasRaw);
      input.pause();
      input.removeListener("data", onData);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\u0003") { cleanup(); output.write("\n"); process.exit(130); }
        else if (ch === "\r" || ch === "\n") { cleanup(); output.write("\n"); resolvePromise(value); return; }
        else if (ch === "\u007f" || ch === "\b") {
          if (value) { value = value.slice(0, -1); output.write("\b \b"); }
        } else if (ch >= " ") { value += ch; output.write("*"); }
      }
    };
    input.on("data", onData);
  });
}

function derive(passphrase, salt) {
  if (String(passphrase || "").length < 8) throw new Error("رمز پشتیبان باید حداقل ۸ نویسه باشد");
  return scryptSync(String(passphrase), salt, 32, { N, r: R, p: P, maxmem: 128 * 1024 * 1024 });
}

async function backup(privatePath, outPath) {
  if (!existsSync(privatePath)) throw new Error(`کلید خصوصی پیدا نشد: ${privatePath}`);
  const pem = readFileSync(privatePath);
  createPrivateKey(pem); // اعتبارسنجی قبل از نوشتن پشتیبان
  const first = await askHidden("یک رمز قوی برای فایل پشتیبان: ");
  if (!first) throw new Error("رمز خالی است");
  const second = process.env.SARAFI_KEY_PASSPHRASE !== undefined ? first : await askHidden("تکرار رمز: ");
  if (first !== second) throw new Error("رمزها یکسان نیستند");
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derive(first, salt), nonce);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(pem), cipher.final()]);
  const data = Buffer.concat([ciphertext, cipher.getAuthTag()]);
  const doc = {
    format: FORMAT,
    kdf: "scrypt",
    n: N, r: R, p: P,
    salt: salt.toString("base64"),
    nonce: nonce.toString("base64"),
    data: data.toString("base64"),
    createdAt: new Date().toISOString(),
  };
  writeFileSync(outPath, JSON.stringify(doc, null, 2) + "\n");
  console.log(`\n✔ پشتیبان رمزگذاری‌شده ذخیره شد: ${outPath}`);
  console.log("رمز را جدا از این فایل و در جای امن نگه دارید.\n");
}

async function restore(backupPath, privatePath, force) {
  if (!existsSync(backupPath)) throw new Error(`فایل پشتیبان پیدا نشد: ${backupPath}`);
  if (existsSync(privatePath) && !force) {
    throw new Error(`کلید خصوصی از قبل وجود دارد: ${privatePath}\nبرای جایگزینی --force بدهید`);
  }
  const doc = JSON.parse(readFileSync(backupPath, "utf8"));
  if (doc.format !== FORMAT || doc.kdf !== "scrypt") throw new Error("قالب فایل پشتیبان پشتیبانی نمی‌شود");
  const n = Number(doc.n || N), r = Number(doc.r || R), p = Number(doc.p || P);
  if (n < 2 ** 12 || n > 2 ** 20 || r < 1 || p < 1) throw new Error("پارامترهای scrypt معتبر نیستند");
  const passphrase = await askHidden("رمز فایل پشتیبان: ");
  if (!passphrase) throw new Error("رمز خالی است");
  const salt = Buffer.from(doc.salt, "base64");
  const nonce = Buffer.from(doc.nonce, "base64");
  const data = Buffer.from(doc.data, "base64");
  if (data.length <= 16) throw new Error("فایل پشتیبان ناقص است");
  const key = scryptSync(String(passphrase), salt, 32, { N: n, r, p, maxmem: 128 * 1024 * 1024 });
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(AAD);
  decipher.setAuthTag(data.subarray(data.length - 16));
  let pem;
  try {
    pem = Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]);
  } catch {
    throw new Error("رمز پشتیبان نادرست است یا فایل آسیب دیده");
  }
  createPrivateKey(pem);
  writeFileSync(privatePath, pem, { mode: 0o600 });
  try { chmodSync(privatePath, 0o600); } catch { /* ویندوز */ }
  console.log(`\n✔ کلید خصوصی بازیابی شد: ${privatePath}\n`);
}

const [cmd, a, b] = process.argv.slice(2);
try {
  if (cmd === "backup") {
    await backup(resolve(a || DEFAULT_PRIVATE), resolve(b || DEFAULT_BACKUP));
  } else if (cmd === "restore") {
    const force = process.argv.includes("--force");
    await restore(resolve(a || DEFAULT_BACKUP), resolve(b || DEFAULT_PRIVATE), force);
  } else {
    console.log("استفاده:\n  node key-backup.mjs backup  [private.pem] [backup.enc]\n  node key-backup.mjs restore [backup.enc] [private.pem] [--force]");
  }
} catch (e) {
  fail(e.message);
} finally {
  input.pause();
}
