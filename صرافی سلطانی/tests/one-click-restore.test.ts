// @vitest-environment node
import { describe, it, expect, vi } from "vitest";

// آزمون‌ها در Node اجرا می‌شوند؛ برای بررسی قوانین ورودی، محیط دسکتاپ را شبیه‌سازی می‌کنیم.
vi.mock("../src/db/database", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  isTauri: () => true,
}));

import { createBackupEncoder, BACKUP_MIN_PASSPHRASE } from "../src/lib/backupCrypto";
import { decryptBackupBytesToFile } from "../src/lib/fullBackup";
import { validateRestoreRequest, RESTORE_CONFIRM_WORD, type RestoreRequest } from "../src/lib/oneClickRestore";

const PASS = "رمز-بازیابی-طولانی-۲۰۲۶";
const SQL = "CREATE TABLE customers (uid TEXT);\nINSERT INTO customers VALUES ('علی سلطانی 💱');\n";

async function encodeToBytes(sql: string, pass = PASS): Promise<Uint8Array> {
  const enc = await createBackupEncoder(pass, new Date("2026-12-28T00:00:00Z"));
  const text = enc.headerLine + (await enc.encodeChunk(sql)) + (await enc.finish());
  return new TextEncoder().encode(text);
}

async function* asStream(bytes: Uint8Array, size = 97): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < bytes.length; i += size) yield bytes.slice(i, i + size);
}

describe("one-click restore: decrypt to memory", () => {
  it("returns the exact SQL as an in-memory File", async () => {
    const bytes = await encodeToBytes(SQL);
    const { file, chunks } = await decryptBackupBytesToFile(asStream(bytes), PASS);
    expect(await file.text()).toBe(SQL);
    expect(chunks).toBeGreaterThan(0);
  }, 30000);

  it("rejects a wrong passphrase before anything is imported", async () => {
    const bytes = await encodeToBytes(SQL);
    await expect(decryptBackupBytesToFile(asStream(bytes), PASS + "x")).rejects.toThrow();
  }, 30000);

  it("rejects an incomplete file (missing END marker)", async () => {
    const bytes = await encodeToBytes(SQL);
    const text = new TextDecoder().decode(bytes);
    const lines = text.trimEnd().split("\n");
    const truncated = new TextEncoder().encode(lines.slice(0, -1).join("\n") + "\n");
    await expect(decryptBackupBytesToFile(asStream(truncated), PASS)).rejects.toThrow();
  }, 30000);
});

describe("one-click restore: request validation", () => {
  const base: RestoreRequest = {
    source: { kind: "local", path: "C:\\b\\x.sbk", label: "x" },
    passphrase: PASS,
    mode: "merge",
    confirmText: "",
  };

  it("requires a backup folder for the safety copy", () => {
    expect(validateRestoreRequest(base, "")).toMatch(/پوشهٔ بکاپ/);
  });

  it("requires a source", () => {
    const req = { ...base, source: { kind: "local", path: "", label: "" } } as RestoreRequest;
    expect(validateRestoreRequest(req, "C:\\b")).toMatch(/فایل بکاپ/);
  });

  it("enforces the minimum passphrase length", () => {
    expect(validateRestoreRequest({ ...base, passphrase: "کوتاه" }, "C:\\b")).toMatch(String(BACKUP_MIN_PASSPHRASE));
  });

  it("merge needs no typed confirmation", () => {
    expect(validateRestoreRequest(base, "C:\\b")).toBeNull();
  });

  it("full replace needs the exact confirmation word", () => {
    const replace = { ...base, mode: "replace" as const };
    expect(validateRestoreRequest({ ...replace, confirmText: "" }, "C:\\b")).toMatch(RESTORE_CONFIRM_WORD);
    expect(validateRestoreRequest({ ...replace, confirmText: "بازيابي" }, "C:\\b")).not.toBeNull();
    expect(validateRestoreRequest({ ...replace, confirmText: RESTORE_CONFIRM_WORD }, "C:\\b")).toBeNull();
  });
});
