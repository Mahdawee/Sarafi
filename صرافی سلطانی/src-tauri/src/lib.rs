//! صرافی سلطانی — لایهٔ بومی Tauri
//! SQLite از طریق دستورهای بومی db_gate.rs، انتخاب فایل از طریق plugin-dialog و نوشتن جریانی بکاپ توسط دستورهای بومی.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;
use tauri_plugin_fs::{FsExt, OpenOptions};

mod db_gate;
mod github_publish;
mod drive_oauth;

struct BackupSession {
    path: PathBuf,
    writer: BufWriter<File>,
    bytes: u64,
}

#[derive(Default)]
struct BackupSessions(Mutex<HashMap<String, BackupSession>>);

/// باز کردن فایل مقصد بکاپ؛ نوشتن به‌صورت تکه‌تکه انجام می‌شود تا فایل
/// چندگیگابایتی هرگز در حافظهٔ وب‌ویو ساخته نشود.
#[tauri::command]
fn backup_begin(app: tauri::AppHandle, path: String, state: State<'_, BackupSessions>) -> Result<String, String> {
    // در اندروید دیالوگ ذخیره یک content:// URI برمی‌گرداند که std::fs نمی‌تواند
    // آن را باز کند؛ برای همین از API افزونهٔ fs استفاده می‌شود که FileDescriptor
    // اندروید را می‌گیرد. مسیرهای معمولی دسکتاپ مثل قبل با std باز می‌شوند.
    let file = if path.contains("://") {
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(true);
        app.fs().open(PathBuf::from(&path), options).map_err(|e| format!("ایجاد فایل بکاپ ممکن نشد: {e}"))?
    } else {
        File::create(&path).map_err(|e| format!("ایجاد فایل بکاپ ممکن نشد: {e}"))?
    };
    let mut map = state.0.lock().map_err(|_| "قفل داخلی بکاپ خراب است".to_string())?;
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let id = format!("bk-{nanos}-{}", map.len());
    map.insert(id.clone(), BackupSession {
        path: PathBuf::from(path),
        writer: BufWriter::with_capacity(1024 * 1024, file),
        bytes: 0,
    });
    Ok(id)
}

#[tauri::command]
fn backup_chunk(id: String, text: String, state: State<'_, BackupSessions>) -> Result<u64, String> {
    let mut map = state.0.lock().map_err(|_| "قفل داخلی بکاپ خراب است".to_string())?;
    let session = map.get_mut(&id).ok_or_else(|| "نشست بکاپ پیدا نشد".to_string())?;
    session.writer.write_all(text.as_bytes()).map_err(|e| format!("نوشتن بکاپ ناموفق شد: {e}"))?;
    session.bytes += text.len() as u64;
    Ok(session.bytes)
}

#[tauri::command]
fn backup_finish(id: String, state: State<'_, BackupSessions>) -> Result<u64, String> {
    let mut map = state.0.lock().map_err(|_| "قفل داخلی بکاپ خراب است".to_string())?;
    let mut session = map.remove(&id).ok_or_else(|| "نشست بکاپ پیدا نشد".to_string())?;
    session.writer.flush().map_err(|e| format!("تکمیل بکاپ ناموفق شد: {e}"))?;
    session.writer.get_ref().sync_all().map_err(|e| format!("ذخیرهٔ نهایی بکاپ ناموفق شد: {e}"))?;
    Ok(session.bytes)
}

#[tauri::command]
fn backup_abort(id: String, state: State<'_, BackupSessions>) -> Result<(), String> {
    let mut map = state.0.lock().map_err(|_| "قفل داخلی بکاپ خراب است".to_string())?;
    if let Some(session) = map.remove(&id) {
        drop(session.writer);
        let _ = std::fs::remove_file(session.path);
    }
    Ok(())
}

/// نوشتن یک فایل خروجی (CSV/Excel) در مسیری که دیالوگ ذخیره برگردانده است.
/// در اندروید این مسیر یک content:// URI است و باید از طریق FileDescriptor
/// افزونهٔ fs نوشته شود؛ مسیرهای معمولی دسکتاپ با std نوشته می‌شوند.
#[tauri::command]
fn save_file_bytes(app: tauri::AppHandle, path: String, bytes: Vec<u8>) -> Result<(), String> {
    let mut file = if path.contains("://") {
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(true);
        app.fs().open(PathBuf::from(&path), options)
            .map_err(|e| format!("ایجاد فایل خروجی ممکن نشد: {e}"))?
    } else {
        File::create(&path).map_err(|e| format!("ایجاد فایل خروجی ممکن نشد: {e}"))?
    };
    file.write_all(&bytes).map_err(|e| format!("نوشتن فایل خروجی ناموفق شد: {e}"))?;
    file.sync_all().map_err(|e| format!("ذخیرهٔ نهایی فایل خروجی ناموفق شد: {e}"))?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    // فقط یک نمونه از برنامه اجازهٔ اجرا دارد؛ چند نمونهٔ هم‌زمان باعث
    // قفل‌شدن فایل SQLite و خطای «database is locked» می‌شدند.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        use tauri::Manager;
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }));

    builder
        .manage(BackupSessions::default())
        .manage(db_gate::DbState::default())
        .invoke_handler(tauri::generate_handler![backup_begin, backup_chunk, backup_finish, backup_abort, save_file_bytes, db_gate::db_init, db_gate::db_select, db_gate::db_execute, db_gate::db_close, db_gate::activation_save, db_gate::activation_clear, db_gate::activation_status, github_publish::supervisor_github_publish, github_publish::supervisor_gh_diagnose, github_publish::supervisor_gh_dispatch, github_publish::supervisor_gh_workflow_status, github_publish::open_supervisor_site, drive_oauth::drive_open_url, drive_oauth::drive_oauth_wait, drive_oauth::drive_token_save, drive_oauth::drive_token_load, drive_oauth::drive_token_clear, drive_oauth::drive_secret_save, drive_oauth::drive_secret_load, drive_oauth::drive_secret_clear, github_publish::cloudflare_token_save, github_publish::cloudflare_token_load, github_publish::cloudflare_token_clear, github_publish::cloudflare_api, github_publish::public_site_check])
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .setup(|_app| {
            #[cfg(debug_assertions)]
            println!("صرافی سلطانی — حالت توسعه");
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("خطا در اجرای برنامهٔ صرافی سلطانی");
}
