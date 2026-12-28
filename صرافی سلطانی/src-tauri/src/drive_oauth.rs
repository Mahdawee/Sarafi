//! ورود OAuth به Google Drive با PKCE (بدون کلید مخفی) و نگهداری توکن تازه‌سازی.
//!
//! - مرورگر سیستم باز می‌شود؛ پاسخ Google به یک شنونده روی 127.0.0.1 برمی‌گردد.
//! - پارامتر state بررسی می‌شود تا پاسخ‌های جعلی پذیرفته نشوند.
//! - توکن تازه‌سازی فقط در Windows Credential Manager ذخیره می‌شود؛ توکن دسترسی فقط در حافظهٔ JS است.
//! - فقط مجوز drive.file درخواست می‌شود (فقط فایل‌هایی که خود برنامه ساخته).

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicU64, Ordering};
use std::process::Command;
use std::time::{Duration, Instant};

const SERVICE: &str = "af.soltani.sarafi";
const USER: &str = "google-drive-refresh";
/// آدرس‌هایی که برنامه می‌تواند در مرورگر باز کند (ورود Google، کنسول ساخت پروژه، پوشهٔ Drive).
const ALLOWED_PREFIXES: [&str; 3] = [
    "https://accounts.google.com/",
    "https://console.cloud.google.com/",
    "https://drive.google.com/",
];

#[cfg(windows)]
fn no_window(cmd: &mut Command) -> &mut Command {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000)
}

/// باز کردن یک صفحهٔ مجاز Google در مرورگر پیش‌فرض (فقط آدرس‌های فهرست ALLOWED_PREFIXES).
#[tauri::command]
pub fn drive_open_url(url: String) -> Result<(), String> {
    if !ALLOWED_PREFIXES.iter().any(|p| url.starts_with(p)) || url.len() > 2000 || url.contains(|c: char| c.is_whitespace()) {
        return Err("این آدرس مجاز نیست.".to_string());
    }
    #[cfg(windows)]
    let result = no_window(Command::new("rundll32").args(["url.dll,FileProtocolHandler", &url])).spawn();
    #[cfg(target_os = "macos")]
    let result = Command::new("open").arg(&url).spawn();
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let result = Command::new("xdg-open").arg(&url).spawn();
    result.map(|_| ()).map_err(|e| format!("باز کردن مرورگر ناموفق بود: {e}"))
}

/// منتظر پاسخ Google روی 127.0.0.1:port می‌ماند و کد اجازه را برمی‌گرداند.
#[tauri::command]
pub async fn drive_oauth_wait(port: u16, state: String) -> Result<String, String> {
    // هر ورود تازه، شنونده‌های قدیمی را لغو می‌کند تا پورت آزاد شود.
    let generation = WAIT_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn_blocking(move || wait_for_code(port, &state, generation))
        .await
        .map_err(|e| format!("خطای داخلی ورود: {e}"))?
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => { out.push(b' '); i += 1; }
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
                match u8::from_str_radix(hex, 16) {
                    Ok(v) => { out.push(v); i += 3; }
                    Err(_) => { out.push(b'%'); i += 1; }
                }
            }
            b => { out.push(b); i += 1; }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn respond(stream: &mut std::net::TcpStream, status: &str, body: &str) {
    let page = format!(
        "<!doctype html><meta charset=\"utf-8\"><title>صرافی سلطانی</title><body style=\"font-family:sans-serif;direction:rtl;text-align:center;padding:40px\"><h2>{}</h2><p>می‌توانید این پنجره را ببندید و به برنامه برگردید.</p></body>",
        body
    );
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        page.as_bytes().len(),
        page
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

/// شمارندهٔ نسل شنونده: فقط آخرین درخواست ورود فعال می‌ماند.
static WAIT_GENERATION: AtomicU64 = AtomicU64::new(0);

fn wait_for_code(port: u16, expected_state: &str, generation: u64) -> Result<String, String> {
    if expected_state.len() < 16 || expected_state.len() > 200 {
        return Err("حالت ورود نامعتبر است.".to_string());
    }
    // اگر تلاش قبلی هنوز پورت را نگه داشته، کمی صبر می‌کنیم تا آزاد شود.
    let mut attempts = 0;
    let listener = loop {
        match TcpListener::bind(("127.0.0.1", port)) {
            Ok(l) => break l,
            Err(e) => {
                attempts += 1;
                if attempts >= 30 {
                    return Err(format!("پورت ورود باز نشد (شاید برنامهٔ دیگری آن را گرفته): {e}"));
                }
                std::thread::sleep(Duration::from_millis(200));
            }
        }
    };
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("آمادهٔ شنیدن پاسخ ناموفق بود: {e}"))?;
    let deadline = Instant::now() + Duration::from_secs(300);

    loop {
        if Instant::now() > deadline {
            return Err("مهلت ورود به Google تمام شد. دوباره تلاش کنید.".to_string());
        }
        if WAIT_GENERATION.load(Ordering::SeqCst) != generation {
            return Err("این تلاش ورود با تلاش جدیدتری جایگزین شد.".to_string());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]).into_owned();
                let target = req.lines().next().unwrap_or("").split_whitespace().nth(1).unwrap_or("");
                if !target.starts_with("/callback?") {
                    // درخواست‌های دیگر (مثل favicon) را نادیده می‌گیریم و منتظر پاسخ اصلی می‌مانیم.
                    respond(&mut stream, "404 Not Found", "صفحه پیدا نشد");
                    continue;
                }
                let query = &target["/callback?".len()..];
                let (mut code, mut got_state, mut error) = (None::<String>, None::<String>, None::<String>);
                for kv in query.split('&') {
                    let mut it = kv.splitn(2, '=');
                    let k = it.next().unwrap_or("");
                    let v = percent_decode(it.next().unwrap_or(""));
                    match k {
                        "code" => code = Some(v),
                        "state" => got_state = Some(v),
                        "error" => error = Some(v),
                        _ => {}
                    }
                }
                if got_state.as_deref() != Some(expected_state) {
                    // پاسخ قدیمی یا جعلی: فقط همین درخواست رد می‌شود و شنونده برای پاسخ درست می‌ماند.
                    respond(&mut stream, "400 Bad Request", "ورود تأیید نشد");
                    continue;
                }
                if let Some(e) = error {
                    respond(&mut stream, "200 OK", "ورود لغو شد");
                    return Err(format!("ورود به Google لغو شد: {e}"));
                }
                respond(&mut stream, "200 OK", "ورود موفق بود");
                return code.ok_or_else(|| "کد اجازه در پاسخ Google نبود.".to_string());
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) => return Err(format!("خطا در شنیدن پاسخ ورود: {e}")),
        }
    }
}

/// ذخیرهٔ توکن تازه‌سازی در Credential Manager.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn drive_token_save(token: String) -> Result<(), String> {
    if token.is_empty() || token.len() > 4096 {
        return Err("توکن نامعتبر است.".to_string());
    }
    keyring::Entry::new(SERVICE, USER)
        .and_then(|e| e.set_password(&token))
        .map_err(|e| format!("ذخیرهٔ توکن ناموفق بود: {e}"))
}

/// خواندن توکن تازه‌سازی؛ اگر ذخیره نشده باشد None برمی‌گردد.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn drive_token_load() -> Result<Option<String>, String> {
    let entry = keyring::Entry::new(SERVICE, USER).map_err(|e| format!("دسترسی به Credential Manager ناموفق بود: {e}"))?;
    match entry.get_password() {
        Ok(t) => Ok(Some(t)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("خواندن توکن ناموفق بود: {e}")),
    }
}

/// حذف توکن (قطع اتصال Drive از این کامپیوتر).
#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn drive_token_clear() -> Result<(), String> {
    let entry = keyring::Entry::new(SERVICE, USER).map_err(|e| format!("دسترسی به Credential Manager ناموفق بود: {e}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("حذف توکن ناموفق بود: {e}")),
    }
}

// نسخهٔ موبایل: Drive پشتیبانی نمی‌شود (keyring برای این پلتفرم کامپایل نمی‌شود).
#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn drive_token_save(_token: String) -> Result<(), String> {
    Err("اتصال Google Drive فقط در نسخهٔ دسکتاپ پشتیبانی می‌شود.".to_string())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn drive_token_load() -> Result<Option<String>, String> {
    Ok(None)
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn drive_token_clear() -> Result<(), String> {
    Ok(())
}

/// کلید مخفی کلاینت Desktop (Google آن را برای تبادل کد لازم دارد). فقط در Credential Manager ذخیره می‌شود.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
const SECRET_USER: &str = "google-drive-client-secret";

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn drive_secret_save(secret: String) -> Result<(), String> {
    let v = secret.trim();
    if v.is_empty() || v.len() > 512 {
        return Err("کلید مخفی نامعتبر است.".to_string());
    }
    keyring::Entry::new(SERVICE, SECRET_USER)
        .and_then(|e| e.set_password(v))
        .map_err(|e| format!("ذخیرهٔ کلید مخفی ناموفق بود: {e}"))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn drive_secret_load() -> Result<Option<String>, String> {
    let entry = keyring::Entry::new(SERVICE, SECRET_USER).map_err(|e| format!("دسترسی به Credential Manager ناموفق بود: {e}"))?;
    match entry.get_password() {
        Ok(t) => Ok(Some(t)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("خواندن کلید مخفی ناموفق بود: {e}")),
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn drive_secret_clear() -> Result<(), String> {
    let entry = keyring::Entry::new(SERVICE, SECRET_USER).map_err(|e| format!("دسترسی به Credential Manager ناموفق بود: {e}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("حذف کلید مخفی ناموفق بود: {e}")),
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn drive_secret_save(_secret: String) -> Result<(), String> {
    Err("اتصال Google Drive فقط در نسخهٔ دسکتاپ پشتیبانی می‌شود.".to_string())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn drive_secret_load() -> Result<Option<String>, String> {
    Ok(None)
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn drive_secret_clear() -> Result<(), String> {
    Ok(())
}
