# راه‌اندازی یک‌باره بکاپ صرافی سلطانی (روی کامپیوتر خود شما اجرا شود)
# اجرا: powershell -NoProfile -ExecutionPolicy Bypass -File setup-backup.ps1

param(
  [string]$ToolsDir     = "$PSScriptRoot\tools",
  [string]$Repo         = "rclone:gdrive:sarafi-backup",
  [string]$TaskName     = 'SarafiBackupDaily',
  [string]$BackupTime   = '03:00',
  [string]$PasswordDir  = "$env:LOCALAPPDATA\SarafiBackup"
)

$ErrorActionPreference = 'Stop'
$restic = Join-Path $ToolsDir 'restic.exe'
$sqlite = Join-Path $ToolsDir 'sqlite3.exe'
$rclone = Join-Path $ToolsDir 'rclone.exe'
$passFile = Join-Path $PasswordDir 'restic-pass.dpapi'

foreach ($exe in @($restic, $sqlite, $rclone)) {
  if (-not (Test-Path $exe)) { throw "ابزار پیدا نشد: $exe — فایل‌ها را در پوشهٔ tools قرار دهید (راهنمای README)." }
}
New-Item -ItemType Directory -Force -Path $PasswordDir | Out-Null

# ۱) رمز بکاپ: یک بار وارد می‌شود و با DPAPI ویندوز رمز می‌شود (در فایل متنی ذخیره نمی‌شود).
if (-not (Test-Path $passFile)) {
  Write-Host 'رمز بکاپ را دو بار وارد کنید (این رمز را جای امنی یادداشت کنید؛ بدون آن بکاپ قابل بازیابی نیست).'
  $p1 = Read-Host 'رمز بکاپ' -AsSecureString
  $p2 = Read-Host 'تکرار رمز' -AsSecureString
  $s1 = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($p1))
  $s2 = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($p2))
  if ($s1 -ne $s2 -or [string]::IsNullOrEmpty($s1)) { throw 'دو رمز یکی نیستند یا خالی هستند.' }
  $p1 | ConvertFrom-SecureString | Set-Content -Path $passFile -Encoding ASCII
  $s1 = $null; $s2 = $null
  Write-Host 'رمز ذخیره شد (فقط برای همین کاربر ویندوز قابل خواندن است).'
}

# ۲) ساخت مخزن در صورت نبودن
$env:RESTIC_REPOSITORY = $Repo
$secure = Get-Content $passFile | ConvertTo-SecureString
$env:RESTIC_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
& $restic snapshots *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Host 'مخزن بکاپ پیدا نشد؛ ساخته می‌شود...'
  & $restic init
  if ($LASTEXITCODE -ne 0) { throw 'ساخت مخزن ناموفق بود. تنظیم rclone (remote به نام gdrive) را بررسی کنید.' }
}
Remove-Item Env:RESTIC_PASSWORD -ErrorAction SilentlyContinue

# ۳) زمان‌بندی روزانه در Task Scheduler (اگر کامپیوتر خاموش بود، هنگام روشن شدن اجرا می‌شود)
$script = Join-Path $PSScriptRoot 'backup-sarafi.ps1'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 6)

# وظیفهٔ روزانه: فقط بکاپ
$dailyAction = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$script`""
Register-ScheduledTask -TaskName $TaskName -Action $dailyAction `
  -Trigger (New-ScheduledTaskTrigger -Daily -At $BackupTime) -Settings $settings -Force | Out-Null
Write-Host "زمان‌بندی روزانه «$TaskName» ساخته شد (ساعت $BackupTime)."

# وظیفهٔ هفتگی: یکشنبه‌ها با نگهداری (حذف نسخه‌های قدیمی + بررسی مخزن)
$weeklyAction = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$script`" -Maintenance"
Register-ScheduledTask -TaskName "$TaskName-Maintenance" -Action $weeklyAction `
  -Trigger (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At ([datetime]::ParseExact($BackupTime,'HH:mm',$null).AddHours(1).ToString('HH:mm'))) `
  -Settings $settings -Force | Out-Null
Write-Host "زمان‌بندی هفتگی «$TaskName-Maintenance» ساخته شد (یکشنبه‌ها)."

Write-Host 'آماده است. برای اجرای آزمایشی همین حالا:'
Write-Host "  powershell -NoProfile -ExecutionPolicy Bypass -File `"$script`""
