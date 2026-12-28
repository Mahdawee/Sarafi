# تست بازیابی ماهانه: آخرین بکاپ را در پوشهٔ موقت بازیابی می‌کند و سالم بودنش را بررسی می‌کند.
# دیتابیس زنده برنامه تغییر نمی‌کند.
# اجرا: powershell -NoProfile -ExecutionPolicy Bypass -File restore-test.ps1

param(
  [string]$ToolsDir     = "$PSScriptRoot\tools",
  [string]$Repo         = "rclone:gdrive:sarafi-backup",
  [string]$PasswordFile = "$env:LOCALAPPDATA\SarafiBackup\restic-pass.dpapi"
)

$ErrorActionPreference = 'Stop'
$restic = Join-Path $ToolsDir 'restic.exe'
$sqlite = Join-Path $ToolsDir 'sqlite3.exe'
$target = Join-Path $env:TEMP ('sarafi-restore-test-' + (Get-Date -Format 'yyyyMMddHHmmss'))

$secure = Get-Content $PasswordFile | ConvertTo-SecureString
$env:RESTIC_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
$env:RESTIC_REPOSITORY = $Repo
try {
  New-Item -ItemType Directory -Force -Path $target | Out-Null
  & $restic restore latest --target $target
  if ($LASTEXITCODE -ne 0) { throw 'بازیابی ناموفق بود.' }

  $db = Get-ChildItem -Path $target -Recurse -Filter 'sarafi-soltani.db' | Select-Object -First 1
  if (-not $db) { throw 'فایل دیتابیس در بکاپ پیدا نشد.' }

  $integrity = (& $sqlite $db.FullName 'PRAGMA integrity_check;') -join ''
  if ($integrity.Trim() -ne 'ok') { throw "بررسی سلامت ناموفق: $integrity" }
  Write-Output 'بازیابی و بررسی سلامت: موفق (ok)'
  Write-Output ('حجم فایل بازیابی‌شده: {0:N1} MB' -f ($db.Length / 1MB))
  Write-Output 'تست بازیابی تمام شد.'
  exit 0
}
catch {
  Write-Output ('تست بازیابی ناموفق: ' + $_.Exception.Message)
  exit 1
}
finally {
  Remove-Item Env:RESTIC_PASSWORD -ErrorAction SilentlyContinue
  if (Test-Path $target) { Remove-Item $target -Recurse -Force -ErrorAction SilentlyContinue }
}
