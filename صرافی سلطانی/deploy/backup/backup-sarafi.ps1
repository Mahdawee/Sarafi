# بکاپ شبانهٔ دیتابیس صرافی سلطانی با restic
# اجرا: powershell -NoProfile -ExecutionPolicy Bypass -File backup-sarafi.ps1
# با -Maintenance: علاوه بر بکاپ، حذف نسخه‌های قدیمی و بررسی سلامت مخزن هم انجام می‌شود.

param(
  [string]$DbPath       = "$env:APPDATA\af.soltani.sarafi\sarafi-soltani.db",
  [string]$ToolsDir     = "$PSScriptRoot\tools",
  [string]$Repo         = "rclone:gdrive:sarafi-backup",
  [string]$PasswordFile = "$env:LOCALAPPDATA\SarafiBackup\restic-pass.dpapi",
  [string]$LogDir       = "$env:LOCALAPPDATA\SarafiBackup\logs",
  [switch]$Maintenance
)

# در PowerShell 5.1، خروجی stderr ابزارهای بومی نباید خودش خطا بسازد؛ کد خروج را خودمان چک می‌کنیم.
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$logFile = Join-Path $LogDir ("backup-{0:yyyyMMdd}.log" -f (Get-Date))
$sqlite  = Join-Path $ToolsDir 'sqlite3.exe'
$restic  = Join-Path $ToolsDir 'restic.exe'
$snapDir = Join-Path $env:TEMP 'sarafi-snap'
$snap    = Join-Path $snapDir 'sarafi-soltani.db'

function Write-Log([string]$msg) {
  $line = '{0:yyyy-MM-dd HH:mm:ss}  {1}' -f (Get-Date), $msg
  Add-Content -Path $logFile -Value $line -Encoding UTF8
  Write-Output $line
}

function Invoke-Native([string]$exe, [string[]]$arguments) {
  $out = & $exe @arguments 2>&1
  $code = $LASTEXITCODE
  $out | ForEach-Object { Write-Log ("   " + $_) }
  if ($code -ne 0) { throw "دستور ناموفق بود (کد $code): $([IO.Path]::GetFileName($exe))" }
  return $out
}

try {
  Write-Log '--- شروع بکاپ ---'
  if (-not (Test-Path $DbPath))  { throw "فایل دیتابیس پیدا نشد: $DbPath" }
  if (-not (Test-Path $sqlite))  { throw "sqlite3.exe پیدا نشد: $sqlite" }
  if (-not (Test-Path $restic))  { throw "restic.exe پیدا نشد: $restic" }
  if (-not (Test-Path $PasswordFile)) { throw "فایل رمز بکاپ پیدا نشد؛ اول setup-backup.ps1 را اجرا کنید." }

  # رمز restic از فایل DPAPI خوانده می‌شود (فقط برای همین کاربر ویندوز قابل باز شدن است).
  $secure = Get-Content $PasswordFile | ConvertTo-SecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  $env:RESTIC_PASSWORD   = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  $env:RESTIC_REPOSITORY = $Repo

  # ۱) کپی سازگار و فشرده از دیتابیس زنده (VACUUM INTO داده‌های فایل WAL را هم می‌گیرد).
  New-Item -ItemType Directory -Force -Path $snapDir | Out-Null
  if (Test-Path $snap) { Remove-Item $snap -Force }
  $snapSql = "PRAGMA busy_timeout=15000; VACUUM INTO '" + ($snap -replace "'", "''") + "';"
  Invoke-Native $sqlite @($DbPath, $snapSql) | Out-Null
  Write-Log ('کپی ساخته شد: {0:N1} MB' -f ((Get-Item $snap).Length / 1MB))

  # ۲) بررسی سلامت کپی قبل از ارسال
  $integrity = (Invoke-Native $sqlite @($snap, 'PRAGMA integrity_check;')) -join ''
  if ($integrity.Trim() -ne 'ok') { throw "کپی دیتابیس سالم نیست: $integrity" }
  Write-Log 'بررسی سلامت کپی: ok'

  # ۳) ارسال به فضای ابری (فشرده‌سازی و رمزنگاری خود restic؛ فقط تغییرات جدید آپلود می‌شوند)
  Invoke-Native $restic @('backup', $snap, '--tag', 'daily', '--host', $env:COMPUTERNAME, '--compression', 'auto') | Out-Null
  Write-Log 'بکاپ به فضای ابری ارسال شد.'

  # ۴) نگهداری: ۷ روزانه، ۴ هفتگی، ۶ ماهانه (هفته‌ای یک بار با -Maintenance)
  if ($Maintenance) {
    Invoke-Native $restic @('forget', '--keep-daily', '7', '--keep-weekly', '4', '--keep-monthly', '6', '--prune') | Out-Null
    Write-Log 'نسخه‌های قدیمی حذف شدند (prune).'
    Invoke-Native $restic @('check') | Out-Null
    Write-Log 'بررسی سلامت مخزن: ok'
  }

  Write-Log '--- بکاپ با موفقیت تمام شد ---'
  exit 0
}
catch {
  Write-Log ("خطا: " + $_.Exception.Message)
  Write-Log '--- بکاپ ناموفق بود ---'
  exit 1
}
finally {
  if (Test-Path $snap) { Remove-Item $snap -Force -ErrorAction SilentlyContinue }
  Remove-Variable -Name RESTIC_PASSWORD -Scope Global -ErrorAction SilentlyContinue
  Remove-Item Env:RESTIC_PASSWORD -ErrorAction SilentlyContinue
}
