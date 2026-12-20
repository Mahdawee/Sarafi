//! صرافی سلطانی — لایهٔ بومی Tauri
//! SQLite از طریق plugin-sql، انتخاب فایل از طریق plugin-dialog و نوشتن جریانی بکاپ توسط دستورهای بومی.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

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
fn backup_begin(path: String, state: State<'_, BackupSessions>) -> Result<String, String> {
    let file = File::create(&path).map_err(|e| format!("ایجاد فایل بکاپ ممکن نشد: {e}"))?;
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
        .invoke_handler(tauri::generate_handler![backup_begin, backup_chunk, backup_finish, backup_abort])
        .plugin(tauri_plugin_sql::Builder::default().build())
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
