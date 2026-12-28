/**
 * رمزنگاری بکاپ کامل (فرمت sarafi-backup-v1).
 *
 * هر تکهٔ SQL ابتدا فشرده (zlib) و سپس رمزنگاری می‌شود.
 *
 * ساختار فایل (متنی، هر خط یک واحد):
 *   خط ۱: هدر JSON شامل فرمت و پارامترهای KDF (PBKDF2-SHA256، نمک تصادفی).
 *   خط‌های بعد: هر خط = base64(iv) + ":" + base64(ciphertext) برای یک تکهٔ SQL.
 *   خط آخر: تکهٔ پایانی با متن "END:<تعداد تکه‌ها>" — نبودنش یعنی فایل ناقص است.
 *
 * امنیت:
 * - AES-GCM برای هر تکه؛ هر تکه IV تصادفی ۹۶ بیتی دارد.
 * - شمارهٔ تکه به‌عنوان AAD به رمزنگاری بسته می‌شود، پس جابه‌جایی یا حذف تکه‌ها شناسایی می‌شود.
 * - رمز در فایل ذخیره نمی‌شود؛ فقط نمک و تکرار KDF.
 * - بدون رمز درست یا با هر دستکاری، رمزگشایی خطا می‌دهد و هیچ SQL ناقصی برنمی‌گرداند.
 */

export const BACKUP_FORMAT = "sarafi-backup-v1";
export const BACKUP_ITERATIONS = 600_000;
export const BACKUP_MIN_PASSPHRASE = 12;
const END_PREFIX = "END:";

export interface BackupHeader {
  format: typeof BACKUP_FORMAT;
  kdf: { name: "PBKDF2"; hash: "SHA-256"; iterations: number; salt: string };
  cipher: { name: "AES-GCM"; ivBytes: 12; tagBits: 128 };
  /** فشرده‌سازی هر تکه قبل از رمزنگاری (zlib). */
  compression: "deflate";
  created: string;
}

function subtleOrThrow(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error("رمزنگاری در این محیط در دسترس نیست.");
  return s;
}

/** فشرده‌سازی zlib با API مرورگر/WebView (CompressionStream). */
async function deflateBytes(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function inflateBytes(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function toB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromB64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** شمارهٔ تکه به‌صورت ۴ بایت big-endian؛ به‌عنوان AAD استفاده می‌شود. */
function indexAad(index: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(new ArrayBuffer(4));
  new DataView(b.buffer).setUint32(0, index >>> 0, false);
  return b;
}

async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const subtle = subtleOrThrow();
  const baseKey = await subtle.importKey(
    "raw",
    new Uint8Array(new TextEncoder().encode(passphrase)),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export function assertBackupPassphrase(passphrase: string): void {
  if (passphrase.length < BACKUP_MIN_PASSPHRASE) {
    throw new Error(`رمز بکاپ باید حداقل ${BACKUP_MIN_PASSPHRASE} نویسه باشد.`);
  }
}

/**
 * یک «نشست رمزنگاری» می‌سازد: هدر و تابع افزودن هر تکه را برمی‌گرداند.
 * بکاپ کامل را تکه‌به‌تکه می‌نویسد؛ هیچ‌گاه کل فایل رمزشده در حافظه نیست.
 */
export async function createBackupEncoder(passphrase: string, now: Date = new Date()) {
  assertBackupPassphrase(passphrase);
  const subtle = subtleOrThrow();
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  const key = await deriveKey(passphrase, salt, BACKUP_ITERATIONS);
  const header: BackupHeader = {
    format: BACKUP_FORMAT,
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations: BACKUP_ITERATIONS, salt: toB64(salt) },
    cipher: { name: "AES-GCM", ivBytes: 12, tagBits: 128 },
    compression: "deflate",
    created: now.toISOString(),
  };
  let count = 0;
  const encryptText = async (text: string): Promise<string> => {
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
    const packed = await deflateBytes(new Uint8Array(new TextEncoder().encode(text)));
    const ct = await subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: indexAad(count), tagLength: 128 },
      key,
      packed
    );
    const line = toB64(iv) + ":" + toB64(new Uint8Array(ct)) + "\n";
    count++;
    return line;
  };
  return {
    headerLine: JSON.stringify(header) + "\n",
    /** یک تکهٔ متنی را رمز می‌کند و خط آماده‌نوشتن را برمی‌گرداند. */
    encodeChunk: (text: string) => encryptText(text),
    /** تکهٔ پایانی را می‌سازد؛ بدون آن فایل معتبر شناخته نمی‌شود. */
    finish: () => encryptText(END_PREFIX + count),
  };
}

/**
 * رمزگشایی جریانی: منبع، تکه‌های بایتی (مثلاً از فایل) است و خروجی SQL به sink داده می‌شود.
 * حافظه ثابت می‌ماند، بنابراین بکاپ چند گیگابایتی هم بازیابی می‌شود.
 * جداکننده خط بایت 0x0A است؛ در UTF-8 این بایت هرگز داخل کاراکتر چندبایتی نیست.
 */
export async function decryptBackupStream(
  source: AsyncIterable<Uint8Array>,
  passphrase: string,
  sink: (sql: string) => Promise<void> | void
): Promise<{ chunks: number }> {
  const subtle = subtleOrThrow();
  const dec = new TextDecoder("utf-8", { fatal: true });
  let key: CryptoKey | null = null;
  let headerDone = false;
  let index = 0;
  let sawEnd = false;

  const processLine = async (raw: Uint8Array) => {
    if (raw.length === 0) return;
    if (sawEnd) throw new Error("فایل بکاپ ساختار نادرست دارد (داده بعد از پایان).");
    const line = new TextDecoder().decode(raw);
    if (!headerDone) {
      let header: BackupHeader;
      try {
        header = JSON.parse(line);
      } catch {
        throw new Error("هدر فایل بکاپ خوانده نشد.");
      }
      if (header.format !== BACKUP_FORMAT) throw new Error("این فایل بکاپ صرافی سلطانی نیست یا نسخه‌اش ناشناخته است.");
      if (header.kdf?.name !== "PBKDF2" || header.kdf.hash !== "SHA-256") throw new Error("روش رمزنگاری فایل پشتیبانی نمی‌شود.");
      if (header.compression !== "deflate") throw new Error("فشرده‌سازی این فایل پشتیبانی نمی‌شود.");
      key = await deriveKey(passphrase, fromB64(header.kdf.salt), header.kdf.iterations);
      headerDone = true;
      return;
    }
    const sep = line.indexOf(":");
    if (sep < 0) throw new Error("ساختار فایل بکاپ خراب است.");
    let plain: ArrayBuffer;
    try {
      plain = await subtle.decrypt(
        { name: "AES-GCM", iv: fromB64(line.slice(0, sep)), additionalData: indexAad(index), tagLength: 128 },
        key!,
        fromB64(line.slice(sep + 1))
      );
    } catch {
      throw new Error("رمز بکاپ اشتباه است یا فایل دستکاری/خراب شده است.");
    }
    const text = dec.decode(await inflateBytes(new Uint8Array(plain)));
    if (text.startsWith(END_PREFIX)) {
      if (Number(text.slice(END_PREFIX.length)) !== index) throw new Error("تعداد تکه‌ها با پایان فایل مطابقت ندارد؛ فایل ناقص است.");
      sawEnd = true;
      return;
    }
    await sink(text);
    index++;
  };

  let pending: Uint8Array = new Uint8Array(new ArrayBuffer(0));
  for await (const part of source) {
    const merged = new Uint8Array(new ArrayBuffer(pending.length + part.length));
    merged.set(pending, 0);
    merged.set(part, pending.length);
    let start = 0;
    for (let i = 0; i < merged.length; i++) {
      if (merged[i] === 0x0a) {
        await processLine(merged.subarray(start, i));
        start = i + 1;
      }
    }
    pending = new Uint8Array(merged.slice(start));
  }
  await processLine(pending);

  if (!headerDone) throw new Error("فایل بکاپ معتبر نیست.");
  if (!sawEnd) throw new Error("فایل بکاپ ناقص است (بخش پایانی پیدا نشد).");
  return { chunks: index };
}

/** رمزگشایی یک فایل بکاپ که کاملاً در حافظه است (برای آزمون و فایل‌های کوچک). */
export async function decryptBackupText(fileText: string, passphrase: string): Promise<string> {
  const parts: string[] = [];
  const bytes = new Uint8Array(new TextEncoder().encode(fileText));
  await decryptBackupStream(
    (async function* () { yield bytes; })(),
    passphrase,
    (sql) => { parts.push(sql); }
  );
  return parts.join("");
}
