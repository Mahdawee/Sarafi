//! ارسال فایل‌های رمزشدهٔ سایت ناظران به مخزن GitHub از طریق gh (GitHub CLI) روی همین کامپیوتر.
//!
//! - فقط دو فایل مشخص در مسیر ثابت `supervisor-site/data/` نوشته می‌شوند؛ نام و مسیر از ورودی گرفته نمی‌شود.
//! - توکن هرگز خوانده، نوشته یا لاگ نمی‌شود؛ احراز هویت کاملاً با `gh auth` است.
//! - gh باید روی سیستم نصب و یک‌بار با `gh auth login` وارد شده باشد.

use base64::Engine as _;
use serde::Deserialize;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// سقف انتظار برای هر فراخوانی gh؛ بدون آن، یک اتصال گیرکرده همگام‌سازی را برای همیشه قفل می‌کند.
const GH_TIMEOUT: Duration = Duration::from_secs(120);

#[cfg(windows)]
const GH_EXE: &str = "gh.exe";
#[cfg(not(windows))]
const GH_EXE: &str = "gh";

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

/// مسیرهای احتمالی gh: PATH برنامه و محل‌های معمول نصب در ویندوز.
/// برنامهٔ دسکتاپ ممکن است PATH تازه‌نصب‌شده را نبیند (مثلاً بعد از winget)، پس مسیر کامل هم بررسی می‌شود.
fn gh_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            out.push(dir.join(GH_EXE));
        }
    }
    for var in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(v) = std::env::var_os(var) {
            out.push(PathBuf::from(v).join("GitHub CLI").join(GH_EXE));
        }
    }
    if let Some(v) = std::env::var_os("LOCALAPPDATA") {
        out.push(PathBuf::from(v).join("Microsoft").join("WinGet").join("Links").join(GH_EXE));
    }
    out
}

fn resolve_gh() -> Option<PathBuf> {
    gh_candidates().into_iter().find(|p| p.is_file())
}

/// اجرای gh با ورودی اختیاری از stdin. خروجی: (موفق بودن، stdout، stderr).
/// مخزن GitHub برنامه. gh از پوشهٔ پروژه (که مخزن گیت نیست) اجرا می‌شود، پس باید صریح داده شود.
const GH_REPO: &str = "Mahdawee/Sarafi";

fn run_gh(args: &[&str], stdin_text: Option<&str>) -> Result<(bool, String, String), String> {
    let program = resolve_gh().unwrap_or_else(|| PathBuf::from("gh"));
    let mut cmd = Command::new(program);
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
    // خروجی‌ها را هم‌زمان می‌خوانیم تا پر شدن بافر پیپ، gh را قفل نکند.
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let out_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stdout_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });
    let err_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });

    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if started.elapsed() > GH_TIMEOUT {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("GitHub CLI بیش از ۲ دقیقه پاسخ نداد. اتصال اینترنت و gh را بررسی کنید.".into());
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) => return Err(format!("انتظار برای gh ناموفق بود: {e}")),
        }
    };
    let stdout = out_reader.join().unwrap_or_default();
    let stderr = err_reader.join().unwrap_or_default();
    Ok((
        status.success(),
        String::from_utf8_lossy(&stdout).to_string(),
        String::from_utf8_lossy(&stderr).to_string(),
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
///
/// async + spawn_blocking: دستورهای همگام در Tauri روی نخ اصلی (نخی که پنجرهٔ برنامه
/// را پاسخگو نگه می‌دارد) اجرا می‌شوند. gh شبکه‌ای و کند است و نباید آن نخ را قفل کند،
/// وگرنه ویندوز برنامه را «پاسخ نمی‌دهد» نشان می‌دهد.
#[tauri::command]
pub async fn supervisor_github_publish(files: Vec<PublishFile>, repo: String, branch: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || publish_blocking(files, repo, branch))
        .await
        .map_err(|e| format!("ارسال به GitHub متوقف شد: {e}"))?
}

fn publish_blocking(files: Vec<PublishFile>, repo: String, branch: String) -> Result<String, String> {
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

/// گزارش تشخیص برای کاربر. هیچ توکنی در خروجی نمی‌آید.
/// gh را اجرا می‌کند؛ پس مانند ارسال، روی نخ جدا (نه نخ اصلی) اجرا می‌شود.
#[tauri::command]
pub async fn supervisor_gh_diagnose() -> String {
    tauri::async_runtime::spawn_blocking(diagnose_blocking)
        .await
        .unwrap_or_else(|e| format!("بررسی GitHub CLI متوقف شد: {e}"))
}

fn diagnose_blocking() -> String {
    let mut lines: Vec<String> = Vec::new();
    lines.push(format!("سیستم‌عامل: {}", std::env::consts::OS));

    let in_path = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).any(|d| d.join(GH_EXE).is_file()))
        .unwrap_or(false);
    lines.push(format!("gh در PATH این برنامه: {}", if in_path { "بله" } else { "خیر" }));

    let resolved = resolve_gh();
    match &resolved {
        Some(p) => lines.push(format!("مسیر gh که پیدا شد: {}", p.display())),
        None => lines.push("مسیر gh که پیدا شد: هیچ‌کدام".into()),
    }

    let version = match run_gh(&["--version"], None) {
        Ok((true, out, _)) => Some(format!("نسخه: {}", out.lines().next().unwrap_or("").trim())),
        Ok((false, _, err)) => {
            lines.push(format!("اجرای gh --version ناموفق بود: {}", err.trim()));
            None
        }
        Err(e) => {
            lines.push(e);
            None
        }
    };
    if let Some(v) = &version {
        lines.push(v.clone());
    }

    let mut logged_in = false;
    if version.is_some() {
        match run_gh(&["auth", "status"], None) {
            Ok((true, out, err)) => {
                logged_in = true;
                lines.push("ورود به GitHub: انجام شده".into());
                // توکن را هرگز نمایش نمی‌دهیم
                for l in out.lines().chain(err.lines()) {
                    let t = l.trim();
                    if !t.is_empty() && !t.to_lowercase().contains("token") {
                        lines.push(t.to_string());
                    }
                }
            }
            Ok((false, _, err)) => {
                let filtered: Vec<String> = err
                    .lines()
                    .map(|l| l.trim().to_string())
                    .filter(|l| !l.is_empty() && !l.to_lowercase().contains("token"))
                    .collect();
                lines.push(format!("ورود به GitHub: انجام نشده ({})", filtered.join(" | ")));
            }
            Err(e) => lines.push(e),
        }
    }

    lines.push(String::new());
    let verdict = if resolved.is_none() {
        "نتیجه: gh پیدا نشد. اگر تازه نصب کرده‌اید، برنامهٔ Sarafi و PowerShell را ببندید و دوباره باز کنید. اگر نصب نیست، از cli.github.com نصب کنید."
    } else if version.is_none() {
        "نتیجه: فایل gh پیدا شد ولی اجرا نشد. نسخهٔ نصب‌شده را بررسی یا دوباره نصب کنید."
    } else if !logged_in {
        "نتیجه: gh نصب است ولی وارد نشده. یک‌بار در PowerShell بنویسید: gh auth login"
    } else if !in_path {
        "نتیجه: موفق. gh نصب و وارد شده است. برنامه مسیر کامل gh را استفاده می‌کند."
    } else {
        "نتیجه: موفق. gh نصب و وارد شده است و برنامه می‌تواند از آن استفاده کند."
    };
    lines.push(verdict.into());
    lines.join("\n")
}

/// باز کردن سایت ناظران یا Worker در مرورگر پیش‌فرض. فقط آدرس‌های ثابت زیر مجازند (برابری کامل).
#[tauri::command]
pub fn open_supervisor_site(url: String) -> Result<(), String> {
    const ALLOWED: [&str; 2] = [
        "https://mahdawee.github.io/Sarafi/",
        "https://soltani.aqeel2.workers.dev/",
    ];
    let target: &str = match ALLOWED.iter().copied().find(|a| *a == url.as_str()) {
        Some(a) => a,
        None => return Err("این آدرس مجاز نیست.".into()),
    };
    #[cfg(windows)]
    let result = {
        use std::os::windows::process::CommandExt;
        Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", target])
            .creation_flags(0x0800_0000)
            .spawn()
    };
    #[cfg(target_os = "macos")]
    let result = Command::new("open").arg(target).spawn();
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let result = Command::new("xdg-open").arg(target).spawn();
    result.map(|_| ()).map_err(|e| format!("باز کردن مرورگر ناموفق بود: {e}"))
}

/// workflowهایی که برنامه می‌تواند اجرا یا وضعیتشان را بخواند. فهرست بسته است؛ نام دلخواه پذیرفته نمی‌شود.
const ALLOWED_WORKFLOWS: [&str; 2] = ["supervisor-pages.yml", "supervisor-cloudflare.yml"];

fn check_workflow(name: &str) -> Result<(), String> {
    if ALLOWED_WORKFLOWS.contains(&name) {
        Ok(())
    } else {
        Err(format!("workflow مجاز نیست: {name}"))
    }
}

fn ensure_gh_ready() -> Result<(), String> {
    let (authed, _, _) = run_gh(&["auth", "status"], None)?;
    if !authed {
        return Err("gh وارد نشده است. یک‌بار gh auth login را اجرا کنید (توکن را در برنامه یا چت وارد نکنید).".into());
    }
    Ok(())
}

/// اجرای دستی یک workflow روی شاخهٔ برنامه (workflow_dispatch). خروجی: پیام کوتاه.
#[tauri::command]
pub async fn supervisor_gh_dispatch(workflow: String, branch: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || dispatch_blocking(workflow, branch))
        .await
        .map_err(|e| format!("اجرای workflow متوقف شد: {e}"))?
}

fn dispatch_blocking(workflow: String, branch: String) -> Result<String, String> {
    check_workflow(&workflow)?;
    if !valid_branch(&branch) {
        return Err("نام شاخه نامعتبر است.".into());
    }
    ensure_gh_ready()?;
    let (ok, _, stderr) = run_gh(&["workflow", "run", workflow.as_str(), "--ref", branch.as_str(), "-R", GH_REPO], None)?;
    if !ok {
        return Err(format!("اجرای workflow ناموفق بود: {}", stderr.trim()));
    }
    Ok(format!("{workflow} در GitHub Actions ثبت شد"))
}

/// آخرین اجرای یک workflow روی شاخه، به‌صورت JSON خام (آرایه با حداکثر یک عنصر).
#[tauri::command]
pub async fn supervisor_gh_workflow_status(workflow: String, branch: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || workflow_status_blocking(workflow, branch))
        .await
        .map_err(|e| format!("خواندن وضعیت متوقف شد: {e}"))?
}

fn workflow_status_blocking(workflow: String, branch: String) -> Result<String, String> {
    check_workflow(&workflow)?;
    if !valid_branch(&branch) {
        return Err("نام شاخه نامعتبر است.".into());
    }
    ensure_gh_ready()?;
    let fields = "status,conclusion,createdAt,updatedAt,url,headSha,event";
    let (ok, stdout, stderr) = run_gh(
        &["run", "list", "-R", GH_REPO, "--workflow", workflow.as_str(), "--branch", branch.as_str(), "--limit", "1", "--json", fields],
        None,
    )?;
    if !ok {
        return Err(format!("خواندن وضعیت ناموفق بود: {}", stderr.trim()));
    }
    Ok(stdout.trim().to_string())
}

/* ------------------------------------------------------------------ */
/* توکن Cloudflare API (فقط Credential Manager؛ هرگز در localStorage یا فایل)  */
/* ------------------------------------------------------------------ */

#[cfg(not(any(target_os = "android", target_os = "ios")))]
const CF_SERVICE: &str = "af.soltani.sarafi";
#[cfg(not(any(target_os = "android", target_os = "ios")))]
const CF_USER: &str = "cloudflare-api-token";

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn cloudflare_token_save(token: String) -> Result<(), String> {
    let v = token.trim();
    if v.is_empty() || v.len() > 512 {
        return Err("توکن Cloudflare نامعتبر است.".to_string());
    }
    keyring::Entry::new(CF_SERVICE, CF_USER)
        .and_then(|e| e.set_password(v))
        .map_err(|e| format!("ذخیرهٔ توکن Cloudflare ناموفق بود: {e}"))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn cloudflare_token_load() -> Result<Option<String>, String> {
    let entry = keyring::Entry::new(CF_SERVICE, CF_USER).map_err(|e| format!("دسترسی به Credential Manager ناموفق بود: {e}"))?;
    match entry.get_password() {
        Ok(t) => Ok(Some(t)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("خواندن توکن Cloudflare ناموفق بود: {e}")),
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn cloudflare_token_clear() -> Result<(), String> {
    let entry = keyring::Entry::new(CF_SERVICE, CF_USER).map_err(|e| format!("دسترسی به Credential Manager ناموفق بود: {e}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("حذف توکن Cloudflare ناموفق بود: {e}")),
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn cloudflare_token_save(_token: String) -> Result<(), String> {
    Err("انتشار Cloudflare فقط در نسخهٔ دسکتاپ پشتیبانی می‌شود.".to_string())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn cloudflare_token_load() -> Result<Option<String>, String> {
    Ok(None)
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn cloudflare_token_clear() -> Result<(), String> {
    Ok(())
}

/* ------------------------------------------------------------------ */
/* پراکسی امن API کلودفلر: درخواست از Rust (بدون CORS/CSP وب‌ویو)      */
/* ------------------------------------------------------------------ */

#[cfg(not(any(target_os = "android", target_os = "ios")))]
const CF_API_PREFIX: &str = "https://api.cloudflare.com/client/v4/accounts/";

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[derive(Deserialize)]
pub struct CloudflareApiRequest {
    method: String,
    url: String,
    /// سرآیند کامل Authorization، مثل `Bearer <token>`. فقط شکل Bearer پذیرفته می‌شود.
    authorization: String,
    content_type: String,
    body: Option<String>,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[derive(serde::Serialize)]
pub struct CloudflareApiResponse {
    status: u16,
    body: String,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub async fn cloudflare_api(req: CloudflareApiRequest) -> Result<CloudflareApiResponse, String> {
    tauri::async_runtime::spawn_blocking(move || cloudflare_api_blocking(req))
        .await
        .map_err(|e| format!("درخواست Cloudflare متوقف شد: {e}"))?
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn cloudflare_api_blocking(req: CloudflareApiRequest) -> Result<CloudflareApiResponse, String> {
    if !req.url.starts_with(CF_API_PREFIX) || req.url.contains("..") || req.url.contains('#') {
        return Err("آدرس درخواست مجاز نیست.".into());
    }
    if !req.authorization.starts_with("Bearer ") || req.authorization.len() > 4096 {
        return Err("سرآیند احراز هویت نامعتبر است.".into());
    }
    if !matches!(req.content_type.as_str(), "application/json" | "application/octet-stream") && !req.content_type.starts_with("multipart/form-data; boundary=") {
        return Err("نوع محتوای درخواست مجاز نیست.".into());
    }
    if req.body.as_ref().map(|b| b.len()).unwrap_or(0) > 200 * 1024 * 1024 {
        return Err("حجم درخواست بیش از حد است.".into());
    }
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(120))
        .build();
    let r = match req.method.as_str() {
        "GET" => agent.get(&req.url),
        "POST" => agent.post(&req.url),
        "PUT" => agent.put(&req.url),
        _ => return Err("روش درخواست مجاز نیست.".into()),
    }
    .set("Authorization", &req.authorization)
    .set("Content-Type", &req.content_type);

    let result = match req.body {
        Some(b) => r.send_bytes(b.as_bytes()),
        None => r.call(),
    };
    match result {
        Ok(resp) => {
            let status = resp.status();
            let body = resp.into_string().unwrap_or_default();
            Ok(CloudflareApiResponse { status, body })
        }
        // پاسخ‌های HTTP خطا (مثل 403) هم به برنامه برمی‌گردند تا پیام Cloudflare نمایش داده شود.
        Err(ureq::Error::Status(status, resp)) => {
            let body = resp.into_string().unwrap_or_default();
            Ok(CloudflareApiResponse { status, body })
        }
        Err(e) => Err(format!("اتصال به Cloudflare برقرار نشد: {e}")),
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub async fn cloudflare_api(_req: serde_json::Value) -> Result<serde_json::Value, String> {
    Err("انتشار Cloudflare فقط در نسخهٔ دسکتاپ پشتیبانی می‌شود.".to_string())
}

/* ------------------------------------------------------------------ */
/* بررسی آدرس منتشرشده: آیا Worker واقعاً محتوای سایت را نشان می‌دهد؟  */
/* ------------------------------------------------------------------ */

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[derive(serde::Serialize)]
pub struct PublicSiteCheck {
    status: u16,
    /// بخشی از متن صفحه (برای تشخیص خطا یا صفحهٔ خالی).
    snippet: String,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub async fn public_site_check(url: String) -> Result<PublicSiteCheck, String> {
    tauri::async_runtime::spawn_blocking(move || public_site_check_blocking(url))
        .await
        .map_err(|e| format!("بررسی آدرس متوقف شد: {e}"))?
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn public_site_check_blocking(url: String) -> Result<PublicSiteCheck, String> {
    // فقط آدرس‌های workers.dev خود حساب، با https؛ هیچ میزبان دیگری پذیرفته نیست.
    let ok_prefix = url.starts_with("https://") && !url.contains("..") && !url.contains('#') && !url.contains('@');
    let host = url.trim_start_matches("https://").split('/').next().unwrap_or("");
    if !ok_prefix || !host.ends_with(".workers.dev") || host.len() > 253 {
        return Err("آدرس بررسی مجاز نیست.".into());
    }
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(20)).build();
    let resp = match agent.get(&url).set("User-Agent", "SarafiSupervisorCheck/1.0").call() {
        Ok(r) => r,
        Err(ureq::Error::Status(_, r)) => r,
        Err(e) => return Err(format!("اتصال به آدرس برقرار نشد: {e}")),
    };
    let status = resp.status();
    let mut buf = Vec::new();
    // حداکثر ۴۰ کیلوبایت؛ برای تشخیص عنوان صفحه کافی است.
    let _ = resp.into_reader().take(40 * 1024).read_to_end(&mut buf);
    let snippet: String = String::from_utf8_lossy(&buf).chars().take(600).collect();
    Ok(PublicSiteCheck { status, snippet })
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub async fn public_site_check(_url: String) -> Result<serde_json::Value, String> {
    Err("بررسی آدرس Cloudflare فقط در نسخهٔ دسکتاپ پشتیبانی می‌شود.".to_string())
}
