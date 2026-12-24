//! گیت لایسنس و سقف استفاده در لایهٔ Rust
//! ---------------------------------------
//! دسترسی مستقیم وب‌ویو به SQL بسته شده است (plugin-sql از برنامه حذف شده)؛
//! همهٔ کوئری‌ها از همین دستورها می‌گذرند و اینجا بررسی می‌شوند:
//!
//! ۱) درج در جدول‌های سقف‌دار فقط وقتی مجاز است که لایسنس معتبر (امضای
//!    ECDSA با کلید عمومی تعبیه‌شده یا کد owner) یا پایان‌نیافتنِ seed باشد.
//! ۲) بدون لایسنس، شمار ردیف‌های واقعی (بدون دادهٔ نمونه و حساب‌های سیستمی)
//!    با سقف نسخهٔ رایگان مقایسه می‌شود و بیش از آن رد می‌شود.
//! ۳) فعال‌سازی در فایل app_config/activation.json ذخیره می‌شود؛ محتوای آن
//!    فایل همیشه دوباره راستی‌آزمایی می‌شود (جعل فایل فقط به ضرر مهاجم است).

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::{STANDARD as B64_STD, URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine as _;
use rusqlite::types::Value as SqlVal;
use rusqlite::{params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value as J};
use sha2::{Digest, Sha256};
use tauri::Manager;

const PRODUCT: &str = "sarafi-soltani";
const LICENSE_VERSION: i64 = 1;
const OWNER_CONTEXT: &str = "sarafi-owner-v1";
const OWNER_HASH: &str = "b68f9f71e2095ae43b424e0fcedd08332e0ded0959b7e170ee69234d5e0839ce";
const SPKI_B64: &str = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEn7t63nt/7Jqln683tv/2mzjCDSWGLAse2/cIkxc7LPHInJwvktdC/mfsNG96jvxHfqgfWg6fpogUvdJWoCv2mQ==";
const DB_FILE: &str = "sarafi-soltani.db";
const ACT_FILE: &str = "activation.json";

/// اتصال مشترک همهٔ پنجره‌ها — یک فایل، یک اتصال، قفل سریالی.
#[derive(Default)]
pub struct DbState(pub Mutex<Option<Connection>>);

fn cfg_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map_err(|e| format!("مسیر دادهٔ برنامه در دسترس نیست: {e}"))
}

fn fmt<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/* ------------------------------------------------------------------ */
/* مقادیر JS → SQLite                                                  */
/* ------------------------------------------------------------------ */

fn to_sql(args: &[J]) -> Result<Vec<SqlVal>, String> {
    let mut out = Vec::with_capacity(args.len());
    for v in args {
        out.push(match v {
            J::Null => SqlVal::Null,
            J::Bool(b) => SqlVal::Integer(if *b { 1 } else { 0 }),
            J::Number(n) => {
                if let Some(i) = n.as_i64() {
                    SqlVal::Integer(i)
                } else if let Some(f) = n.as_f64() {
                    SqlVal::Real(f)
                } else {
                    return Err("مقدار عددی نامعتبر است".into());
                }
            }
            J::String(s) => SqlVal::Text(s.clone()),
            other => SqlVal::Text(other.to_string()),
        });
    }
    Ok(out)
}

fn sql_to_json(v: SqlVal) -> J {
    match v {
        SqlVal::Null => J::Null,
        SqlVal::Integer(i) => json!(i),
        SqlVal::Real(f) => json!(f),
        SqlVal::Text(s) => J::String(s),
        SqlVal::Blob(b) => J::String(B64_STD.encode(b)),
    }
}

/* ------------------------------------------------------------------ */
/* اجرای عادی و SELECT                                                 */
/* ------------------------------------------------------------------ */

fn exec_plain(conn: &Connection, sql: &str, args: &[J]) -> Result<(u64, i64), String> {
    let vals = to_sql(args)?;
    let mut stmt = conn.prepare(sql).map_err(fmt)?;
    {
        let mut cursor = stmt.query(params_from_iter(vals.iter())).map_err(fmt)?;
        while cursor.next().map_err(fmt)?.is_some() {}
    }
    Ok((conn.changes(), conn.last_insert_rowid()))
}

fn select_rows(conn: &Connection, sql: &str, args: &[J]) -> Result<Vec<J>, String> {
    let vals = to_sql(args)?;
    let mut stmt = conn.prepare(sql).map_err(fmt)?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut cursor = stmt.query(params_from_iter(vals.iter())).map_err(fmt)?;
    let mut out = Vec::new();
    while let Some(row) = cursor.next().map_err(fmt)? {
        let mut map = Map::new();
        for (i, name) in names.iter().enumerate() {
            // rusqlite برای Value پیاده‌سازی FromSql ندارد؛ از get_ref می‌گیریم.
            let v: SqlVal = SqlVal::from(row.get_ref(i).map_err(fmt)?);
            map.insert(name.clone(), sql_to_json(v));
        }
        out.push(J::Object(map));
    }
    Ok(out)
}

/* ------------------------------------------------------------------ */
/* تشخیص جدول هدفِ INSERT                                             */
/* ------------------------------------------------------------------ */

fn skip_ws(b: &[u8], i: &mut usize) {
    while *i < b.len() && b[*i].is_ascii_whitespace() {
        *i += 1;
    }
}

fn eat_ident(b: &[u8], i: &mut usize) -> Option<String> {
    skip_ws(b, i);
    if *i >= b.len() {
        return None;
    }
    let quote = if matches!(b[*i], b'`' | b'"' | b'\'') {
        let q = b[*i];
        *i += 1;
        Some(q)
    } else {
        None
    };
    let start = *i;
    while *i < b.len() && (b[*i].is_ascii_alphanumeric() || b[*i] == b'_') {
        *i += 1;
    }
    if *i == start {
        return None;
    }
    let s = String::from_utf8_lossy(&b[start..*i]).to_string();
    if let Some(q) = quote {
        skip_ws(b, i);
        if *i < b.len() && b[*i] == q {
            *i += 1;
        }
    }
    Some(s)
}

fn eat_kw(b: &[u8], i: &mut usize, word: &str) -> bool {
    skip_ws(b, i);
    let w = word.as_bytes();
    if b.len() >= *i + w.len() && b[*i..*i + w.len()].eq_ignore_ascii_case(w) {
        let after = *i + w.len();
        let boundary = after >= b.len()
            || (!b[after].is_ascii_alphanumeric() && b[after] != b'_');
        if boundary {
            *i = after;
            return true;
        }
    }
    false
}

/// اگر عبارت INSERT/REPLACE در یکی از جدول‌های سقف‌دار باشد، نام جدول برمی‌گردد.
fn quota_target(sql: &str) -> Option<&'static str> {
    let b = sql.as_bytes();
    let mut i = 0usize;
    let insert = eat_kw(b, &mut i, "INSERT");
    let replace = !insert && eat_kw(b, &mut i, "REPLACE");
    if !insert && !replace {
        return None;
    }
    if insert {
        let save = i;
        if eat_kw(b, &mut i, "OR") {
            let _ = eat_ident(b, &mut i);
        } else {
            i = save;
        }
        if !eat_kw(b, &mut i, "INTO") {
            return None;
        }
    } else {
        let save = i;
        if !eat_kw(b, &mut i, "INTO") {
            i = save;
        }
    }
    let table = eat_ident(b, &mut i)?;
    match table.as_str() {
        "customers" => Some("customers"),
        "sent_hawala" => Some("sent_hawala"),
        "recieved_hawala" => Some("recieved_hawala"),
        "journal" => Some("journal"),
        "transactions" => Some("transactions"),
        "cheques" => Some("cheques"),
        _ => None,
    }
}

fn limit_of(table: &str) -> i64 {
    match table {
        "customers" => 5,
        _ => 50,
    }
}

fn label_of(table: &str) -> &'static str {
    match table {
        "customers" => "مشتری",
        "sent_hawala" => "حواله ارسالی",
        "recieved_hawala" => "حواله دریافتی",
        "journal" => "سند جمع/بنام",
        "transactions" => "انتقال",
        "cheques" => "چک",
        _ => "مورد",
    }
}

/* ------------------------------------------------------------------ */
/* شمارش سقف (بدون دادهٔ نمونه و حساب‌های سیستمی)                     */
/* ------------------------------------------------------------------ */

fn demo_ids(conn: &Connection, table: &str) -> Vec<i64> {
    let raw: Option<String> = conn
        .query_row("SELECT v FROM _soltani_meta WHERE k='demo_rows'", [], |r| r.get(0))
        .optional()
        .ok()
        .flatten();
    let Some(raw) = raw else { return Vec::new(); };
    let Ok(v) = serde_json::from_str::<J>(&raw) else { return Vec::new(); };
    let Some(arr) = v.get(table).and_then(|a| a.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|x| x.as_i64().or_else(|| x.as_u64().map(|u| u as i64)))
        .collect()
}

fn quota_count(conn: &Connection, table: &str) -> Result<i64, String> {
    if table == "customers" {
        let mut sql = String::from(
            "SELECT COUNT(*) FROM customers WHERE COALESCE(built_in,'no')<>'yes'",
        );
        let ids = demo_ids(conn, table);
        let mut args: Vec<SqlVal> = Vec::new();
        if !ids.is_empty() {
            sql.push_str(" AND id NOT IN (");
            for (n, id) in ids.iter().enumerate() {
                if n > 0 {
                    sql.push(',');
                }
                sql.push('?');
                args.push(SqlVal::Integer(*id));
            }
            sql.push(')');
        }
        let n: i64 = conn
            .query_row(&sql, params_from_iter(args.iter()), |r| r.get(0))
            .map_err(fmt)?;
        Ok(n)
    } else {
        let sql = format!("SELECT COUNT(*) FROM \"{table}\"");
        let n: i64 = conn.query_row(&sql, [], |r| r.get(0)).map_err(fmt)?;
        Ok(n)
    }
}

fn seed_not_done(conn: &Connection) -> bool {
    let v: Option<String> = conn
        .query_row("SELECT v FROM _soltani_meta WHERE k='seed_done'", [], |r| r.get(0))
        .optional()
        .ok()
        .flatten();
    v.as_deref() != Some("1")
}

/* ------------------------------------------------------------------ */
/* لایسنس: کد owner + توکن امضاشدهٔ ECDSA-P256                        */
/* ------------------------------------------------------------------ */

fn sha256_hex(data: &str) -> String {
    let d = Sha256::digest(data.as_bytes());
    d.iter().map(|b| format!("{:02x}", b)).collect()
}

fn owner_matches(input: &str) -> bool {
    let code = input.trim();
    if code.is_empty() {
        return false;
    }
    sha256_hex(&format!("{OWNER_CONTEXT}|{code}")) == OWNER_HASH
}

fn b64_decode(s: &str) -> Result<Vec<u8>, String> {
    let t = s.trim();
    if let Ok(v) = URL_SAFE_NO_PAD.decode(t) {
        return Ok(v);
    }
    if let Ok(v) = URL_SAFE.decode(t) {
        return Ok(v);
    }
    if let Ok(v) = B64_STD.decode(t) {
        return Ok(v);
    }
    let mut p = t.replace('-', "+").replace('_', "/");
    while p.len() % 4 != 0 {
        p.push('=');
    }
    B64_STD.decode(&p).map_err(|_| "رشتهٔ base64 نامعتبر است".into())
}

/// استخراج 04||X||Y از SPKI DER (آخرین بایت‌های کلید P-256).
fn spki_xy(der: &[u8]) -> Option<Vec<u8>> {
    let n = der.len();
    if n < 70 {
        return None;
    }
    let s = n - 68;
    if der[s] == 0x03 && der[s + 1] == 0x42 && der[s + 2] == 0x00 && der[s + 3] == 0x04 {
        let mut v = Vec::with_capacity(65);
        v.push(0x04);
        v.extend_from_slice(&der[s + 4..]);
        Some(v)
    } else {
        None
    }
}

fn verify_ecdsa(body: &[u8], sig: &[u8]) -> Result<(), String> {
    use p256::ecdsa::{signature::Verifier, Signature, VerifyingKey};
    use p256::EncodedPoint;
    let signature =
        Signature::from_slice(sig).map_err(|_| "امضای لایسنس معتبر نیست".to_string())?;
    let der = b64_decode(SPKI_B64)?;
    let xy = spki_xy(&der).ok_or("کلید عمومی برنامه نامعتبر است")?;
    let ep = EncodedPoint::from_bytes(&xy).map_err(|_| "کلید عمومی برنامه نامعتبر است")?;
    let key = VerifyingKey::from_encoded_point(&ep)
        .map_err(|_| "کلید عمومی برنامه نامعتبر است".to_string())?;
    key.verify(body, &signature)
        .map_err(|_| "امضای لایسنس معتبر نیست".to_string())
}

fn device_code(device_id: &str) -> String {
    let d = Sha256::digest(format!("{device_id}|{PRODUCT}").as_bytes());
    let hex: String = d[..10].iter().map(|b| format!("{:02X}", b)).collect();
    format!(
        "{}-{}-{}-{}",
        &hex[0..5],
        &hex[5..10],
        &hex[10..15],
        &hex[15..20]
    )
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// روزها از ۱۹۷۰-۰۱-۰۱ (الگوریتم Hinnant) برای مقایسهٔ تاریخ انقضا.
fn civil_days(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = m as u64;
    let d = d as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe as i64 - 719468
}

fn parse_iso_secs(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 19 || b[10] != b'T' {
        return None;
    }
    let y: i64 = s[0..4].parse().ok()?;
    let mo: u32 = s[5..7].parse().ok()?;
    let d: u32 = s[8..10].parse().ok()?;
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) {
        return None;
    }
    let hh: i64 = s[11..13].parse().ok()?;
    let mm: i64 = s[14..16].parse().ok()?;
    let ss: i64 = s[17..19].parse().ok()?;
    Some(civil_days(y, mo, d) * 86400 + hh * 3600 + mm * 60 + ss)
}

/// راستی‌آزمایی کامل توکن — همان قواعد verifyLicense در JS.
fn verify_token(text: &str, device_id: &str) -> Result<J, String> {
    let raw = text.trim();
    if raw.is_empty() {
        return Err("متن لایسنس خالی است".into());
    }
    let (body, sig): (Vec<u8>, Vec<u8>) = if raw.starts_with('{') {
        let v: J = serde_json::from_str(raw).map_err(|_| "فایل JSON لایسنس نامعتبر است")?;
        if let Some(t) = v.get("token").and_then(|x| x.as_str()) {
            return verify_token(t, device_id);
        }
        let payload = v
            .get("payload")
            .ok_or("فایل JSON لایسنس، فیلد payload یا token ندارد")?;
        let signature = v
            .get("signature")
            .and_then(|x| x.as_str())
            .ok_or("فایل JSON لایسنس، فیلد signature ندارد")?;
        let body = serde_json::to_vec(payload).map_err(fmt)?;
        (body, b64_decode(signature)?)
    } else {
        let compact: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
        let parts: Vec<&str> = compact.split('.').collect();
        if parts.len() != 3 || parts[0] != "v1" {
            return Err(
                "قالب لایسنس شناخته نشد؛ فایل .license.txt یا توکن v1 را وارد کنید".into(),
            );
        }
        (b64_decode(parts[1])?, b64_decode(parts[2])?)
    };
    verify_ecdsa(&body, &sig)?;
    let payload: J =
        serde_json::from_slice(&body).map_err(|_| "محتوای لایسنس قابل خواندن نیست".to_string())?;
    let v = payload.get("v").and_then(|x| x.as_i64()).unwrap_or(0);
    if v != LICENSE_VERSION {
        return Err("نسخهٔ لایسنس پشتیبانی نمی‌شود".into());
    }
    if payload.get("product").and_then(|x| x.as_str()) != Some(PRODUCT) {
        return Err("این لایسنس برای برنامهٔ دیگری صادر شده است".into());
    }
    let id = payload.get("id").and_then(|x| x.as_str()).unwrap_or("");
    let licensee = payload.get("licensee").and_then(|x| x.as_str()).unwrap_or("");
    if id.is_empty() || licensee.is_empty() {
        return Err("اطلاعات لایسنس ناقص است".into());
    }
    if let Some(exp) = payload.get("expiresAt").and_then(|x| x.as_str()) {
        if let Some(ts) = parse_iso_secs(exp) {
            if ts <= now_secs() {
                return Err("مدت لایسنس پایان یافته است".into());
            }
        }
    }
    if let Some(machine) = payload.get("machine").and_then(|x| x.as_str()) {
        if !machine.is_empty() && device_code(device_id) != machine {
            return Err("این لایسنس برای دستگاه دیگری صادر شده است".into());
        }
    }
    Ok(payload)
}

#[derive(Default, Deserialize, Serialize)]
struct Activation {
    #[serde(default)]
    device_id: String,
    #[serde(default)]
    token: String,
    #[serde(default)]
    owner_input: String,
}

fn read_activation(dir: &Path) -> Option<Activation> {
    let raw = std::fs::read_to_string(dir.join(ACT_FILE)).ok()?;
    serde_json::from_str(&raw).ok()
}

/// اگر فعال‌سازی معتبر باشد payload (برای نمایش) برمی‌گردد.
fn activation_payload(dir: &Path) -> Option<J> {
    let act = read_activation(dir)?;
    if owner_matches(&act.owner_input) {
        return Some(json!({
            "id": "OWNER", "edition": "owner", "licensee": "مالک سیستم", "expiresAt": null,
        }));
    }
    if !act.token.is_empty() {
        if let Ok(p) = verify_token(&act.token, &act.device_id) {
            return Some(p);
        }
    }
    None
}

/* ------------------------------------------------------------------ */
/* دستورها (commands)                                                  */
/* ------------------------------------------------------------------ */

#[tauri::command]
pub async fn db_init(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "قفل پایگاه‌داده خراب است".to_string())?;
    if guard.is_some() {
        return Ok(());
    }
    let dir = cfg_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("ساخت پوشهٔ دادهٔ برنامه ناموفق: {e}"))?;
    let conn = Connection::open(dir.join(DB_FILE))
        .map_err(|e| format!("باز کردن پایگاه‌داده ناموفق: {e}"))?;
    let _ = conn.execute_batch(
        "PRAGMA journal_mode=WAL;\
         PRAGMA synchronous=NORMAL;\
         PRAGMA cache_size=-200000;\
         PRAGMA temp_store=MEMORY;\
         PRAGMA foreign_keys=OFF;\
         PRAGMA busy_timeout=10000;\
         PRAGMA mmap_size=134217728;",
    );
    *guard = Some(conn);
    Ok(())
}

#[tauri::command]
pub async fn db_select(
    state: tauri::State<'_, DbState>,
    sql: String,
    params: Option<Vec<J>>,
) -> Result<Vec<J>, String> {
    let guard = state.0.lock().map_err(|_| "قفل پایگاه‌داده خراب است".to_string())?;
    let conn = guard.as_ref().ok_or("پایگاه‌داده هنوز آماده نیست")?;
    select_rows(conn, &sql, &params.unwrap_or_default())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteResult {
    pub rows_affected: u64,
    pub last_insert_id: i64,
}

#[tauri::command]
pub async fn db_execute(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
    sql: String,
    params: Option<Vec<J>>,
    restore: Option<bool>,
) -> Result<ExecuteResult, String> {
    let mut guard = state.0.lock().map_err(|_| "قفل پایگاه‌داده خراب است".to_string())?;
    let conn = guard.as_mut().ok_or("پایگاه‌داده هنوز آماده نیست")?;
    let args = params.unwrap_or_default();

    // بازیابی بکاپ: مسیر مجاز بازگردانی — سقف اعمال نمی‌شود (دادهٔ خودِ کاربر).
    let target = if restore.unwrap_or(false) {
        None
    } else {
        quota_target(&sql)
    };

    let Some(table) = target else {
        let (n, id) = exec_plain(conn, &sql, &args)?;
        return Ok(ExecuteResult { rows_affected: n, last_insert_id: id });
    };

    let dir = cfg_dir(&app)?;
    let licensed = activation_payload(&dir).is_some();
    if licensed || seed_not_done(conn) {
        let (n, id) = exec_plain(conn, &sql, &args)?;
        return Ok(ExecuteResult { rows_affected: n, last_insert_id: id });
    }

    // بدون لایسنس: درج در جدول سقف‌دار — با SAVEPOINT برگشت‌پذیر، بعد شمارش.
    conn.execute_batch("SAVEPOINT sarafi_gate").map_err(fmt)?;
    match exec_plain(conn, &sql, &args) {
        Ok((n, id)) => {
            let count = match quota_count(conn, table) {
                Ok(c) => c,
                Err(e) => {
                    let _ = conn.execute_batch("ROLLBACK TO sarafi_gate; RELEASE sarafi_gate");
                    return Err(e);
                }
            };
            let limit = limit_of(table);
            if count > limit {
                let _ = conn.execute_batch("ROLLBACK TO sarafi_gate; RELEASE sarafi_gate");
                return Err(format!(
                    "سقف نسخهٔ رایگان برای «{}» تمام شد ({} مورد). برای ادامه، لایسنس را از تنظیمات → سیستم → لایسنس فعال کنید.",
                    label_of(table),
                    limit
                ));
            }
            conn.execute_batch("RELEASE sarafi_gate").map_err(fmt)?;
            Ok(ExecuteResult { rows_affected: n, last_insert_id: id })
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK TO sarafi_gate; RELEASE sarafi_gate");
            Err(e)
        }
    }
}

#[tauri::command]
pub async fn db_close(state: tauri::State<'_, DbState>) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "قفل پایگاه‌داده خراب است".to_string())?;
    *guard = None;
    Ok(())
}

#[tauri::command]
pub async fn activation_save(
    app: tauri::AppHandle,
    device_id: String,
    token: Option<String>,
    owner_input: Option<String>,
) -> Result<(), String> {
    let dir = cfg_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("ساخت پوشهٔ برنامه ناموفق: {e}"))?;
    let mut act = Activation { device_id, ..Activation::default() };
    if let Some(oi) = owner_input.filter(|s| !s.trim().is_empty()) {
        if !owner_matches(&oi) {
            return Err("کد owner نادرست است".into());
        }
        act.owner_input = oi.trim().to_string();
        act.token = String::new();
    } else if let Some(tk) = token.filter(|s| !s.trim().is_empty()) {
        verify_token(&tk, &act.device_id)?;
        act.token = tk.trim().to_string();
        act.owner_input = String::new();
    } else {
        return Err("متن لایسنس خالی است".into());
    }
    let data = serde_json::to_string_pretty(&act).map_err(fmt)?;
    std::fs::write(dir.join(ACT_FILE), data)
        .map_err(|e| format!("ذخیرهٔ فعال‌سازی ناموفق: {e}"))
}

#[tauri::command]
pub async fn activation_clear(app: tauri::AppHandle) -> Result<(), String> {
    let dir = cfg_dir(&app)?;
    let _ = std::fs::remove_file(dir.join(ACT_FILE));
    Ok(())
}

#[tauri::command]
pub async fn activation_status(app: tauri::AppHandle) -> Result<J, String> {
    let dir = cfg_dir(&app)?;
    let act = read_activation(&dir);
    let device_id = act.as_ref().map(|a| a.device_id.clone()).unwrap_or_default();
    let device_code_json = if device_id.is_empty() {
        J::Null
    } else {
        json!(device_code(&device_id))
    };
    match activation_payload(&dir) {
        Some(p) => {
            let kind = if p.get("id").and_then(|x| x.as_str()) == Some("OWNER") {
                "owner"
            } else {
                "token"
            };
            Ok(json!({
                "licensed": true,
                "kind": kind,
                "licensee": p.get("licensee").cloned().unwrap_or(J::Null),
                "edition": p.get("edition").cloned().unwrap_or(J::Null),
                "expiresAt": p.get("expiresAt").cloned().unwrap_or(J::Null),
                "deviceCode": device_code_json,
            }))
        }
        None => Ok(json!({
            "licensed": false,
            "kind": null,
            "licensee": null,
            "edition": null,
            "expiresAt": null,
            "deviceCode": device_code_json,
        })),
    }
}
