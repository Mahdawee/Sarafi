import bcrypt from "bcryptjs";
import { first, run, setMeta } from "./database";
import { getSession, setSession, clearSession, type SessionUser } from "../state/session";
import { insertRow, nowSql, uid } from "./util";

export function hashPassword(pw: string): string {
  return bcrypt.hashSync(pw, 10);
}

export function verifyPassword(pw: string, hash: string): boolean {
  if (!hash) return false;
  try {
    let h = hash;
    if (h.startsWith("$2y$")) h = "$2b$" + h.slice(4);
    if (h.startsWith("$2a$")) h = "$2b$" + h.slice(4);
    if (h.startsWith("$2b$")) return bcrypt.compareSync(pw, h);
    if (h.startsWith("$2")) return bcrypt.compareSync(pw, h);
  } catch { /* fallback */ }
  return pw === hash;
}

export interface LoginResult {
  ok: boolean;
  user?: SessionUser;
  error?: string;
}

export async function login(username: string, password: string): Promise<LoginResult> {
  const usernameTrimmed = username.trim();
  if (!usernameTrimmed || !password) return { ok: false, error: "نام کاربری و رمز عبور را وارد کنید" };
  const row = await first<any>(
    `SELECT * FROM users WHERE LOWER(username)=LOWER(?) OR LOWER(name)=LOWER(?) LIMIT 1`,
    [usernameTrimmed, usernameTrimmed]
  );
  if (!row) return { ok: false, error: "کاربر پیدا نشد" };
  if (row.status && !["active", "فعال", "1"].includes(String(row.status).toLowerCase())) {
    return { ok: false, error: "این حساب غیرفعال است" };
  }
  if (!verifyPassword(password, String(row.password || ""))) return { ok: false, error: "رمز عبور نادرست است" };
  const user: SessionUser = {
    id: Number(row.id),
    uid: String(row.uid || ""),
    name: String(row.name || row.username || ""),
    username: String(row.username || row.name || ""),
    role: String(row.role || "viewer"),
    branch_id: String(row.branch_id || ""),
    permissions: String(row.user_access || ""),
  };
  setSession(user);
  // آخرین ورود در متای برنامه ثبت می‌شود؛ ستون users.last_login_at در اسکیمای Mastersoft وجود ندارد.
  await setMeta(`last_login:${row.id}`, nowSql()).catch(() => {});
  return { ok: true, user };
}

export function logout(): void {
  clearSession();
}

export async function currentUser(): Promise<SessionUser | null> {
  return getSession();
}

/** ساخت شیء نشست از ردیف کاربر */
function toSession(row: any): SessionUser {
  return {
    id: Number(row.id),
    uid: String(row.uid || ""),
    name: String(row.name || row.username || ""),
    username: String(row.username || row.name || ""),
    role: String(row.role || "viewer"),
    branch_id: String(row.branch_id || ""),
    permissions: String(row.user_access || ""),
  };
}

/**
 * پس از وارد کردن بکاپ، کاربر نباید از برنامه بیرون بیفتد.
 * یک مدیرِ فعال از خودِ بکاپ را انتخاب می‌کند و نشست را روی او می‌گذارد؛
 * اگر هیچ کاربری در بکاپ نبود، مدیر پیش‌فرض ساخته می‌شود.
 */
export async function ensureImportAccess(): Promise<SessionUser | null> {
  const active = `COALESCE(status,'active') IN ('active','فعال','1')`;
  let row = await first<any>(
    `SELECT * FROM users WHERE ${active} AND LOWER(COALESCE(role,''))='admin' ORDER BY id LIMIT 1`
  );
  if (!row) row = await first<any>(`SELECT * FROM users WHERE LOWER(COALESCE(role,''))='admin' ORDER BY id LIMIT 1`);
  if (!row) row = await first<any>(`SELECT * FROM users WHERE ${active} ORDER BY id LIMIT 1`);
  if (!row) {
    await ensureDefaultAdmin();
    row = await first<any>(`SELECT * FROM users ORDER BY id LIMIT 1`);
  }
  if (!row) return null;
  const user = toSession(row);
  setSession(user);
  return user;
}

export async function ensureDefaultAdmin(): Promise<void> {
  const anyUser = await first<any>(`SELECT 1 AS x FROM users LIMIT 1`);
  if (anyUser) return;
  await insertRow("users", {
    uid: uid("USR"),
    name: "مدیر سیستم",
    username: "admin",
    password: hashPassword("admin123"),
    status: "active",
    role: "admin",
    list_type: "white_list",
    is_customer: "no",
    is_channel: "no",
    channel_account: "no",
    language: "fa",
    created_at: nowSql(),
    import_query: "no",
  });
}

/**
 * تغییر نام کاربری کاربر موجود.
 * یکتایی هم روی username و هم روی name بررسی می‌شود چون ورود با هر دو انجام
 * می‌شود و تکراری‌شدن، انتخاب کاربر هنگام ورود را مبهم می‌کند.
 */
export async function changeUsername(userId: number, newUsername: string): Promise<void> {
  const u = String(newUsername || "").trim();
  if (!u) throw new Error("نام کاربری ضروری است");
  const dup = await first(
    `SELECT id FROM users WHERE id<>? AND (LOWER(username)=LOWER(?) OR LOWER(name)=LOWER(?)) LIMIT 1`,
    [userId, u, u]
  );
  if (dup) throw new Error("این نام کاربری قبلاً وجود دارد");
  await run(`UPDATE users SET username=? WHERE id=?`, [u, userId]);
}

/** تغییر رمز عبور با تأیید رمز فعلی؛ رمز جدید باید حداقل ۶ حرف و متفاوت باشد. */
export async function changePassword(userId: number, currentPassword: string, newPassword: string): Promise<void> {
  const row = await first<any>(`SELECT password FROM users WHERE id=?`, [userId]);
  if (!row) throw new Error("کاربر پیدا نشد");
  if (!verifyPassword(currentPassword, String(row.password || ""))) throw new Error("رمز عبور فعلی نادرست است");
  const np = String(newPassword || "");
  if (np.length < 6) throw new Error("رمز عبور باید حداقل ۶ حرف باشد");
  if (np === currentPassword) throw new Error("رمز جدید باید با رمز فعلی متفاوت باشد");
  await run(`UPDATE users SET password=? WHERE id=?`, [hashPassword(np), userId]);
}

/** تولید کلید بازیابی غیرقابل‌حدس (SRF-XXXX-XXXX-XXXX) بدون حروف مبهم. */
export function generateRecoveryKey(): string {
  const bytes = new Uint8Array(12);
  const g: any = globalThis as any;
  if (g.crypto?.getRandomValues) g.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return `SRF-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

export async function createUser(input: {
  name: string; username: string; password: string; role: string; branchId?: string;
  language?: string; listType?: string; status?: string;
}): Promise<void> {
  await createUserInternal(input, generateRecoveryKey());
}

/**
 * ساخت کاربر همراه با کلید بازیابی — کلید فقط همین یک بار برگردانده می‌شود
 * و باید به کاربر داده شود (برای «فراموشی رمز عبور» بدون اینترنت).
 */
export async function createUserWithRecovery(input: {
  name: string; username: string; password: string; role: string; branchId?: string;
  language?: string; listType?: string; status?: string;
}): Promise<{ recoveryKey: string }> {
  const key = generateRecoveryKey();
  await createUserInternal(input, key);
  return { recoveryKey: key };
}

async function createUserInternal(input: {
  name: string; username: string; password: string; role: string; branchId?: string;
  language?: string; listType?: string; status?: string;
}, recoveryKey: string): Promise<void> {
  if (!input.username.trim()) throw new Error("نام کاربری ضروری است");
  if (input.password.length < 6) throw new Error("رمز عبور باید حداقل ۶ حرف باشد");
  // ورود هم با username و هم با name انجام می‌شود؛ تکراری‌شدن هر کدام با دیگری
  // باعث می‌شود ورود، کاربر اشتباهی را انتخاب کند (LIMIT 1 بدون ORDER BY).
  // نام‌های تکراریِ صرفاً نمایشی آزادند (اسم‌های مشترک) ولی name نباید با
  // username کسی یکی شود.
  const u = input.username.trim();
  const n = String(input.name || "").trim();
  const conds = ["LOWER(username)=LOWER(?)", "LOWER(name)=LOWER(?)"];
  const args: any[] = [u, u];
  if (n) { conds.push("LOWER(username)=LOWER(?)"); args.push(n); }
  const dup = await first(`SELECT id FROM users WHERE ${conds.join(" OR ")} LIMIT 1`, args);
  if (dup) throw new Error("این نام کاربری قبلاً وجود دارد");
  await insertRow("users", {
    uid: uid("USR"),
    name: input.name,
    username: input.username.trim(),
    password: hashPassword(input.password),
    recovery_hash: hashPassword(recoveryKey),
    branch_id: input.branchId || getSession()?.branch_id || null,
    status: input.status || "active",
    role: input.role,
    list_type: input.listType || "black_list",
    is_customer: "no",
    is_channel: "no",
    channel_account: "no",
    language: input.language || "fa",
    created_at: nowSql(),
    import_query: "no",
  });
}

/**
 * بازنشانی رمز عبور با کلید بازیابی — منطق کاملاً آفلاین و محلی:
 * کلید با هش bcrypt ذخیره شده؛ با وارد شدن کلید درست، رمز جدید ست می‌شود.
 */
export async function resetPasswordWithRecovery(username: string, key: string, newPassword: string): Promise<void> {
  const u = String(username || "").trim();
  if (!u) throw new Error("نام کاربری را وارد کنید");
  const k = String(key || "").trim().toUpperCase();
  if (!k) throw new Error("کلید بازیابی را وارد کنید");
  if (String(newPassword || "").length < 6) throw new Error("رمز عبور باید حداقل ۶ حرف باشد");
  const row = await first<any>(
    `SELECT id, recovery_hash FROM users WHERE LOWER(username)=LOWER(?) LIMIT 1`, [u],
  );
  if (!row) throw new Error("کاربر پیدا نشد");
  if (!row.recovery_hash) {
    throw new Error("برای این حساب کلید بازیابی تعریف نشده است؛ از مدیر سیستم بخواهید رمز شما را بازنشانی کند");
  }
  if (!verifyPassword(k, row.recovery_hash)) throw new Error("کلید بازیابی نادرست است");
  await run(`UPDATE users SET password=? WHERE id=?`, [hashPassword(newPassword), row.id]);
}

/**
 * بازنشانی رمز توسط مدیر سیستم (صفحهٔ کاربران) — در صورت نیاز، کلید
 * بازیابی تازه هم ساخته و یک بار برگردانده می‌شود.
 */
export async function adminSetPassword(
  userId: number, newPassword: string, rotateRecovery = false,
): Promise<{ recoveryKey: string | null }> {
  if (String(newPassword || "").length < 6) throw new Error("رمز عبور باید حداقل ۶ حرف باشد");
  const key = rotateRecovery ? generateRecoveryKey() : null;
  const sql = rotateRecovery
    ? `UPDATE users SET password=?, recovery_hash=? WHERE id=?`
    : `UPDATE users SET password=? WHERE id=?`;
  const params: any[] = rotateRecovery
    ? [hashPassword(newPassword), hashPassword(key as string), userId]
    : [hashPassword(newPassword), userId];
  const res = await run(sql, params);
  if (!Number(res.changes)) throw new Error("کاربر پیدا نشد");
  return { recoveryKey: key };
}
