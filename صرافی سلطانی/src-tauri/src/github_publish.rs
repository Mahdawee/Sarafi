//! ارسال فایل‌های رمزشدهٔ سایت ناظران به مخزن GitHub از طریق gh (GitHub CLI) روی همین کامپیوتر.
//!
//! - فقط دو فایل مشخص در مسیر ثابت `supervisor-site/data/` نوشته می‌شوند؛ نام و مسیر از ورودی گرفته نمی‌شود.
//! - توکن هرگز خوانده، نوشته یا لاگ نمی‌شود؛ احراز هویت کاملاً با `gh auth` است.
//! - gh باید روی سیستم نصب و یک‌بار با `gh auth login` وارد شده باشد.

use base64::Engine as _;
use serde::Deserialize;
use std::io::Write;
use std::process::{Command, Stdio};

#[derive(Deserialize)]
pub struct PublishFile {
    pub name: String,
    pub content: String,
}

const ALLOWED_FILES: [&str; 2] = ["balances.enc.json", "balances.enc.js"];

fn valid_repo(repo: &str) -> bool {
    let mut parts = repo.split('/');
    let ok_part = |p: &str| {
        !p.is_empty() && p.len() <= 100 && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    };
    match (parts.next(), parts.next(), parts.next()) {
        (Some(a), Some(b), None) => ok_part(a) && ok_part(b),
        _ => false,
    }
}

fn valid_branch(branch: &str) -> bool {
    !branch.is_empty()
        && branch.len() <= 200
        && !branch.contains("..")
        && !branch.starts_with('/')
        && branch.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' || c == '/')
}

/// اجرای gh با ورودی اختیاری از stdin. خروجی: (موفق بودن، stdout، stderr).
fn run_gh(args: &[&str], stdin_text: Option<&str>) -> Result<(bool, String, String), String> {
    let mut cmd = Command::new("gh");
    cmd.args(args)
        .stdin(if stdin_text.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // جلوگیری از باز شدن پنجرهٔ کنسول سیاه
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "GitHub CLI (gh) روی این سیستم نصب نیست. آن را از cli.github.com نصب و یک‌بار gh auth login را اجرا کنید.".to_string()
        } else {
            format!("اجرای gh ناموفق بود: {e}")
        }
    })?;
    if let Some(text) = stdin_text {
        if let Some(mut input) = child.stdin.take() {
            input.write_all(text.as_bytes()).map_err(|e| format!("ارسال داده به gh ناموفق بود: {e}"))?;
        }
    }
    let out = child.wait_with_output().map_err(|e| format!("انتظار برای gh ناموفق بود: {e}"))?;
    Ok((
        out.status.success(),
        String::from_utf8_lossy(&out.stdout).to_string(),
        String::from_utf8_lossy(&out.stderr).to_string(),
    ))
}

/// sha فعلی فایل در مخزن. اگر فایل وجود نداشته باشد None برمی‌گرداند.
fn current_sha(repo: &str, branch: &str, api_path: &str) -> Result<Option<String>, String> {
    let endpoint = format!("repos/{repo}/contents/{api_path}?ref={branch}");
    let (ok, stdout, stderr) = run_gh(&["api", &endpoint], None)?;
    if ok {
        let v: serde_json::Value = serde_json::from_str(&stdout).map_err(|e| format!("پاسخ GitHub نامعتبر است: {e}"))?;
        return Ok(v.get("sha").and_then(|s| s.as_str()).map(|s| s.to_string()));
    }
    if stderr.contains("404") || stderr.contains("Not Found") {
        return Ok(None);
    }
    Err(format!("خواندن فایل از GitHub ناموفق بود: {}", stderr.trim()))
}

/// آپلود فایل‌ها به مخزن. خروجی: پیام خلاصه.
#[tauri::command]
pub fn supervisor_github_publish(files: Vec<PublishFile>, repo: String, branch: String) -> Result<String, String> {
    if !valid_repo(&repo) {
        return Err("نام مخزن نامعتبر است.".into());
    }
    if !valid_branch(&branch) {
        return Err("نام شاخه نامعتبر است.".into());
    }
    if files.is_empty() || files.len() > ALLOWED_FILES.len() {
        return Err("فهرست فایل‌ها نامعتبر است.".into());
    }
    for f in &files {
        if !ALLOWED_FILES.contains(&f.name.as_str()) {
            return Err(format!("نام فایل مجاز نیست: {}", f.name));
        }
    }

    let (authed, _, _) = run_gh(&["auth", "status"], None)?;
    if !authed {
        return Err("gh وارد نشده است. یک‌بار gh auth login را اجرا کنید (توکن را در برنامه یا چت وارد نکنید).".into());
    }

    let engine = base64::engine::general_purpose::STANDARD;
    for f in &files {
        let api_path = format!("supervisor-site/data/{}", f.name);
        let sha = current_sha(&repo, &branch, &api_path)?;
        let mut body = serde_json::json!({
            "message": format!("supervisor: به‌روزرسانی {} (همگام‌سازی برنامه)", f.name),
            "content": engine.encode(f.content.as_bytes()),
            "branch": branch,
        });
        if let Some(s) = sha {
            body["sha"] = serde_json::Value::String(s);
        }
        let endpoint = format!("repos/{repo}/contents/{api_path}");
        let (ok, _, stderr) = run_gh(&["api", "-X", "PUT", &endpoint, "--input", "-"], Some(&body.to_string()))?;
        if !ok {
            return Err(format!("آپلود {} ناموفق بود: {}", f.name, stderr.trim()));
        }
    }
    Ok(format!("{} فایل به GitHub ارسال شد", files.len()))
}
