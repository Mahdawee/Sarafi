import { describe, it, expect } from "vitest";
import {
  createBackupEncoder,
  decryptBackupText,
  BACKUP_FORMAT,
  BACKUP_MIN_PASSPHRASE,
} from "../src/lib/backupCrypto";

const PASS = "رمز-بکاپ-طولانی-۲۰۲۶";

async function encodeAll(chunks: string[], pass = PASS): Promise<string> {
  const enc = await createBackupEncoder(pass, new Date("2026-12-28T00:00:00Z"));
  let out = enc.headerLine;
  for (const c of chunks) out += await enc.encodeChunk(c);
  out += await enc.finish();
  return out;
}

const SQL_CHUNKS = [
  "-- صرافی سلطانی\nSET NAMES utf8mb4;\n",
  "INSERT INTO customers VALUES ('علی سلطانی', 'افغانستان');\n",
  "INSERT INTO balances VALUES (۱۲۳٫۴۵, 'USD'); -- تست چندبایتی 💱\n",
];

describe("sarafi-backup-v1 encryption", () => {
  it("round-trips Persian and multibyte SQL exactly", async () => {
    const file = await encodeAll(SQL_CHUNKS);
    const sql = await decryptBackupText(file, PASS);
    expect(sql).toBe(SQL_CHUNKS.join(""));
  }, 30000);

  it("writes the expected format header", async () => {
    const file = await encodeAll(SQL_CHUNKS);
    const header = JSON.parse(file.split("\n")[0]);
    expect(header.format).toBe(BACKUP_FORMAT);
    expect(header.kdf.name).toBe("PBKDF2");
    expect(header.cipher.name).toBe("AES-GCM");
  }, 30000);

  it("never stores the passphrase or plaintext SQL in the file", async () => {
    const file = await encodeAll(SQL_CHUNKS);
    expect(file).not.toContain(PASS);
    expect(file).not.toContain("علی سلطانی");
    expect(file).not.toContain("INSERT INTO");
  }, 30000);

  it("uses fresh randomness so two backups of the same data differ", async () => {
    const a = await encodeAll(SQL_CHUNKS);
    const b = await encodeAll(SQL_CHUNKS);
    expect(a).not.toBe(b);
  }, 30000);

  it("rejects a wrong passphrase", async () => {
    const file = await encodeAll(SQL_CHUNKS);
    await expect(decryptBackupText(file, "رمز-اشتباه-خیلی-طولانی")).rejects.toThrow(/رمز بکاپ اشتباه/);
  }, 30000);

  it("detects a modified frame", async () => {
    const file = await encodeAll(SQL_CHUNKS);
    const lines = file.split("\n");
    // یک بایت از ciphertext تکهٔ اول را عوض می‌کنیم
    const target = lines[1];
    const sep = target.indexOf(":");
    const ct = target.slice(sep + 1);
    const flipped = (ct[5] === "A" ? "B" : "A");
    lines[1] = target.slice(0, sep + 1) + ct.slice(0, 5) + flipped + ct.slice(6);
    await expect(decryptBackupText(lines.join("\n"), PASS)).rejects.toThrow();
  }, 30000);

  it("detects a truncated file (missing end marker)", async () => {
    const file = await encodeAll(SQL_CHUNKS);
    const lines = file.split("\n").filter(Boolean);
    const truncated = lines.slice(0, -1).join("\n") + "\n";
    await expect(decryptBackupText(truncated, PASS)).rejects.toThrow(/ناقص|پایان/);
  }, 30000);

  it("detects reordered frames (index is authenticated)", async () => {
    const file = await encodeAll(SQL_CHUNKS);
    const lines = file.split("\n").filter(Boolean);
    const swapped = [lines[0], lines[2], lines[1], ...lines.slice(3)].join("\n") + "\n";
    await expect(decryptBackupText(swapped, PASS)).rejects.toThrow();
  }, 30000);

  it("rejects a short passphrase before encrypting", async () => {
    await expect(createBackupEncoder("x".repeat(BACKUP_MIN_PASSPHRASE - 1))).rejects.toThrow();
  });

  it("rejects non-backup files", async () => {
    await expect(decryptBackupText("hello\nworld\n", PASS)).rejects.toThrow();
  });
});

describe("streaming decrypt", () => {
  it("restores identical SQL when input arrives in tiny, misaligned byte pieces", async () => {
    const file = await encodeAll(SQL_CHUNKS);
    const bytes = new TextEncoder().encode(file);
    const pieces: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i += 7) pieces.push(bytes.slice(i, i + 7));
    const out: string[] = [];
    const { decryptBackupStream } = await import("../src/lib/backupCrypto");
    const res = await decryptBackupStream((async function* () { for (const p of pieces) yield p; })(), PASS, (s) => { out.push(s); });
    expect(out.join("")).toBe(SQL_CHUNKS.join(""));
    expect(res.chunks).toBe(SQL_CHUNKS.length);
  }, 30000);
});

describe("compression", () => {
  it("shrinks repetitive SQL well below plaintext size", async () => {
    const row = "INSERT INTO balances VALUES (123456, 'USD', 'علی سلطانی', 'افغانستان', 987.65);\n";
    const chunks = Array.from({ length: 200 }, () => row.repeat(2000));
    const file = await encodeAll(chunks);
    const plainBytes = chunks.join("").length;
    expect(file.length).toBeLessThan(plainBytes * 0.2);
    expect(await decryptBackupText(file, PASS)).toBe(chunks.join(""));
  }, 60000);
});
