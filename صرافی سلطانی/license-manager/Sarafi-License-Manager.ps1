#Requires -Version 5.1
<#
.SYNOPSIS
  مدیر لایسنس صرافی سلطانی — نسخهٔ گرافیکی بومی ویندوز (PowerShell + WinForms).

.DESCRIPTION
  فقط با کتابخانه‌های خود ویندوز (.NET Framework و WinForms) کار می‌کند؛
  نیازی به نصب پایتون، نود یا هیچ کتابخانهٔ دیگری نیست و روی هر لپتاپ
  ویندوز ۱۰/۱۱ بدون هیچ نصبی باز می‌شود.

  اجرا:  Sarafi-License-Manager.cmd (دوکلیک)  یا  اجرای مستقیم این فایل.

  آزمون خودکار (بدون باز کردن پنجره — برای CI):
    powershell -NoProfile -ExecutionPolicy Bypass -File Sarafi-License-Manager.ps1 -SelfTest
    پارامترهای کمکی: -KeyDir <پوشه کلیدها>  -VerifyFile <فایل لایسنس برای بررسی>
                     -IssueFile <مسیر خروجی توکن صادره>

  نکتهٔ امنیتی: کلید خصوصی فقط از keys/private.pem خوانده می‌شود و هرگز
  داخل این اسکریپت یا داخل برنامهٔ صرافی جاسازی نمی‌شود.
#>
param(
  [switch]$SelfTest,
  [switch]$UiProbe,
  [string]$KeyDir = "",
  [string]$VerifyFile = "",
  [string]$IssueFile = ""
)

$ErrorActionPreference = "Stop"

# --------------------------------------------------------------------------
# ثابت‌ها (باید با src/license/config.ts و license_core.py یکی باشد)
# --------------------------------------------------------------------------
$Script:Product = "sarafi-soltani"
$Script:OwnerContext = "sarafi-owner-v1"
$Script:OwnerHash = "b68f9f71e2095ae43b424e0fcedd08332e0ded0959b7e170ee69234d5e0839ce"
$Script:Base = $PSScriptRoot
$Script:KeyDir = if ($KeyDir) { $KeyDir } else { Join-Path $Script:Base "keys" }
$Script:OutDir = Join-Path $Script:Base "licenses"
$Script:PrivatePath = Join-Path $Script:KeyDir "private.pem"
$Script:PublicPath = Join-Path $Script:KeyDir "public.pem"
$Script:Key = $null
$Script:PubKey = $null
$Script:KeyError = ""
$Script:LastToken = ""
$Script:Quiet = $false

# --------------------------------------------------------------------------
# کمکی‌های DER / PEM
# --------------------------------------------------------------------------
function Read-DerTlv {
  param([byte[]]$Bytes, [int]$Offset)
  if ($null -eq $Bytes -or $Offset + 2 -gt $Bytes.Length) { throw "ساختار DER ناقص است" }
  $tag = $Bytes[$Offset]
  $i = $Offset + 1
  $len = $Bytes[$i]
  $i++
  if ($len -band 0x80) {
    $n = $len -band 0x7F
    if ($n -lt 1 -or $n -gt 4) { throw "طول نامعتبر در DER" }
    $len = 0
    for ($k = 0; $k -lt $n; $k++) {
      if ($i -ge $Bytes.Length) { throw "DER ناقص است" }
      $len = ($len -shl 8) -bor $Bytes[$i]
      $i++
    }
  }
  if ($i + $len -gt $Bytes.Length) { throw "محتوای DER از حد فایل بیشتر است" }
  $content = New-Object byte[] $len
  if ($len -gt 0) { [Array]::Copy($Bytes, $i, $content, 0, $len) }
  return @{ Tag = $tag; Content = $content; Next = $i + $len }
}

function ConvertFrom-Pem {
  param([string]$Text, [string]$Label)
  $m = [regex]::Match($Text, "-----BEGIN $Label-----(.*?)-----END $Label-----", "Singleline")
  if (-not $m.Success) { throw "بخش BEGIN/END $Label در فایل پیدا نشد" }
  $b64 = ($m.Groups[1].Value -replace "\s", "")
  return [Convert]::FromBase64String($b64)
}

function New-EcdsaFromParameters {
  param($Parameters)
  $ec = New-Object System.Security.Cryptography.ECDsaCng
  $ec.ImportParameters($Parameters)
  return $ec
}

function Get-EcdsaPrivate {
  param([string]$Path)
  $der = ConvertFrom-Pem (Get-Content -Raw -LiteralPath $Path) "PRIVATE KEY"
  $outer = Read-DerTlv $der 0
  if (($outer.Tag -band 0x1F) -ne 16) { throw "قالب کلید خصوصی نامعتبر است" }
  $body = $outer.Content
  $pos = 0
  $t = Read-DerTlv $body $pos; $pos = $t.Next   # نسخه
  $t = Read-DerTlv $body $pos; $pos = $t.Next   # الگوریتم
  $t = Read-DerTlv $body $pos                   # OCTET STRING → ECPrivateKey
  if ($t.Tag -ne 4) { throw "بخش کلید خصوصی در فایل پیدا نشد" }
  $inner = $t.Content
  $t2 = Read-DerTlv $inner 0
  # Next انتهای همان TLV است؛ برای ورود به داخل SEQ باید از اندازهٔ هدر بگذریم
  $p2 = $t2.Next - $t2.Content.Length
  $t2 = Read-DerTlv $inner $p2; $p2 = $t2.Next  # نسخهٔ EC
  $t2 = Read-DerTlv $inner $p2; $p2 = $t2.Next  # مقدار d
  if ($t2.Tag -ne 4 -or $t2.Content.Length -ne 32) { throw "کلید خصوصی باید ECDSA P-256 باشد" }
  $d = [byte[]]$t2.Content
  $qx = $null; $qy = $null
  while ($p2 -lt $inner.Length) {
    $t2 = Read-DerTlv $inner $p2; $p2 = $t2.Next
    if ((($t2.Tag -band 0xC0) -eq 0x80) -and (($t2.Tag -band 0x1F) -eq 1)) {
      $bs = Read-DerTlv $t2.Content 0
      if ($bs.Tag -ne 3 -or $bs.Content.Length -ne 66 -or $bs.Content[0] -ne 0 -or $bs.Content[1] -ne 4) {
        throw "کلید عمومی داخل فایل کلید خصوصی نامعتبر است"
      }
      $qx = [byte[]]($bs.Content[2..33])
      $qy = [byte[]]($bs.Content[34..65])
    }
  }
  if ($null -eq $qx) {
    $sibling = Join-Path (Split-Path -Parent $Path) "public.pem"
    if (Test-Path -LiteralPath $sibling) {
      $pp = (Get-EcdsaPublic $sibling).ExportParameters($false)
      $qx = $pp.Q.X
      $qy = $pp.Q.Y
    } else {
      throw "کلید عمومی داخل فایل کلید خصوصی نیست"
    }
  }
  $par = New-Object System.Security.Cryptography.ECParameters
  $par.Curve = [System.Security.Cryptography.ECCurve+NamedCurves]::nistP256
  $par.D = $d
  $q = New-Object System.Security.Cryptography.ECPoint
  $q.X = $qx
  $q.Y = $qy
  $par.Q = $q
  return (New-EcdsaFromParameters $par)
}

function Get-EcdsaPublic {
  param([string]$Path)
  $der = ConvertFrom-Pem (Get-Content -Raw -LiteralPath $Path) "PUBLIC KEY"
  $outer = Read-DerTlv $der 0
  if (($outer.Tag -band 0x1F) -ne 16) { throw "قالب کلید عمومی نامعتبر است" }
  $pos = 0
  $t = Read-DerTlv $outer.Content $pos; $pos = $t.Next  # الگوریتم
  $t = Read-DerTlv $outer.Content $pos                  # BIT STRING
  if ($t.Tag -ne 3 -or $t.Content.Length -ne 66 -or $t.Content[0] -ne 0 -or $t.Content[1] -ne 4) {
    throw "کلید عمومی P-256 نامعتبر است"
  }
  $par = New-Object System.Security.Cryptography.ECParameters
  $par.Curve = [System.Security.Cryptography.ECCurve+NamedCurves]::nistP256
  $q = New-Object System.Security.Cryptography.ECPoint
  $q.X = [byte[]]($t.Content[2..33])
  $q.Y = [byte[]]($t.Content[34..65])
  $par.Q = $q
  return (New-EcdsaFromParameters $par)
}

function Initialize-Keys {
  $Script:Key = $null
  $Script:PubKey = $null
  $Script:KeyError = ""
  if (Test-Path -LiteralPath $Script:PrivatePath) {
    try { $Script:Key = Get-EcdsaPrivate $Script:PrivatePath }
    catch { $Script:KeyError = $_.Exception.Message }
  } else {
    $Script:KeyError = "کلید خصوصی پیدا نشد: $($Script:PrivatePath)"
  }
  if (Test-Path -LiteralPath $Script:PublicPath) {
    try { $Script:PubKey = Get-EcdsaPublic $Script:PublicPath } catch { }  # خطا بعداً گزارش می‌شود
  }
  if (-not $Script:PubKey -and $Script:Key) { $Script:PubKey = $Script:Key }
}

# --------------------------------------------------------------------------
# کمکی‌های رمزنگاری و توکن
# --------------------------------------------------------------------------
function Get-Sha256 {
  param([byte[]]$Data)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { return $sha.ComputeHash($Data) } finally { $sha.Dispose() }
}

function ConvertTo-B64Url {
  param([byte[]]$Bytes)
  return ([Convert]::ToBase64String($Bytes)).TrimEnd("=").Replace("+", "-").Replace("/", "_")
}

function ConvertFrom-B64Url {
  param([string]$Text)
  $s = $Text.Replace("-", "+").Replace("_", "/")
  $s += "=" * ((4 - ($s.Length % 4)) % 4)
  return [Convert]::FromBase64String($s)
}

function Get-OwnerCodeHash {
  param([string]$Code)
  $norm = ([string]$Code).Trim()
  $data = [System.Text.Encoding]::UTF8.GetBytes("$($Script:OwnerContext)|$norm")
  $hex = -join (Get-Sha256 $data | ForEach-Object { $_.ToString("x2") })
  return $hex
}

function Test-OwnerCode {
  param([string]$Text)
  $t = ([string]$Text).Trim()
  if (-not $t) { return $false }
  return ((Get-OwnerCodeHash $t) -eq $Script:OwnerHash)
}

function New-LicenseId {
  $ms = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
  $alphabet = "0123456789abcdefghijklmnopqrstuvwxyz"
  $b36 = ""
  $n = [int64]$ms
  if ($n -le 0) { $b36 = "0" }
  while ($n -gt 0) {
    $b36 = $alphabet[[int]($n % 36)] + $b36
    $n = [math]::Floor($n / 36)
  }
  $rand = New-Object byte[] 2
  $rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
  try { $rng.GetBytes($rand) } finally { $rng.Dispose() }
  $tail = -join ($rand | ForEach-Object { $_.ToString("x2") })
  return "LIC-" + $b36.ToUpper() + "-" + $tail.ToUpper()
}

function Test-LicenseText {
  param([string]$Text, [string]$Device = "")
  $raw = ([string]$Text).Trim() -replace "\s+", ""
  if (-not $raw) { return @{ Ok = $false; Error = "متن لایسنس خالی است" } }
  $parts = $raw.Split(".")
  if ($parts.Length -ne 3 -or $parts[0] -ne "v1") {
    return @{ Ok = $false; Error = "قالب لایسنس شناخته نشد؛ فایل .license.txt یا توکن v1 را وارد کنید" }
  }
  try {
    $body = ConvertFrom-B64Url $parts[1]
    $sig = ConvertFrom-B64Url $parts[2]
  } catch {
    return @{ Ok = $false; Error = "متن لایسنس قابل خواندن نیست" }
  }
  if ($sig.Length -ne 64) { return @{ Ok = $false; Error = "امضای لایسنس معتبر نیست" } }
  $verifier = $Script:PubKey
  if (-not $verifier) { return @{ Ok = $false; Error = "کلید عمومی برای بررسی امضا در دسترس نیست" } }
  if (-not $verifier.VerifyHash((Get-Sha256 $body), $sig)) {
    return @{ Ok = $false; Error = "امضای لایسنس معتبر نیست" }
  }
  try {
    $payload = [System.Text.Encoding]::UTF8.GetString($body) | ConvertFrom-Json
  } catch {
    return @{ Ok = $false; Error = "محتوای لایسنس خراب است" }
  }
  if ($payload.product -ne $Script:Product) {
    return @{ Ok = $false; Error = "این لایسنس برای برنامهٔ دیگری صادر شده است" }
  }
  if ([int]$payload.v -ne 1) { return @{ Ok = $false; Error = "نسخهٔ لایسنس پشتیبانی نمی‌شود" } }
  if (-not $payload.licensee) { return @{ Ok = $false; Error = "اطلاعات لایسنس ناقص است" } }
  if ($payload.expiresAt) {
    try { $exp = [DateTimeOffset]::Parse($payload.expiresAt) } catch {
      return @{ Ok = $false; Error = "تاریخ انقضای لایسنس نامعتبر است" }
    }
    if ($exp -le [DateTimeOffset]::UtcNow) { return @{ Ok = $false; Error = "مدت لایسنس پایان یافته است" } }
  }
  if ($payload.machine -and $Device -and ($payload.machine -ne $Device)) {
    return @{ Ok = $false; Error = "این لایسنس برای دستگاه دیگری صادر شده است" }
  }
  return @{ Ok = $true; Payload = $payload }
}

function New-LicenseToken {
  param(
    [string]$Name,
    [string]$Org = "",
    [string]$Edition = "pro",
    [int]$Days = 0,
    [string]$Machine = "",
    [string]$Note = ""
  )
  if (-not $Script:Key) { throw "کلید خصوصی آماده نیست: $($Script:KeyError)" }
  $name = ([string]$Name).Trim()
  if (-not $name) { throw "نام دارندهٔ لایسنس الزامی است" }
  $issued = [DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
  $exp = $null
  if ($Days -gt 0) { $exp = [DateTime]::UtcNow.AddDays($Days).ToString("yyyy-MM-ddTHH:mm:ss.fffZ") }
  $machine = ([string]$Machine).Trim()
  $payload = [ordered]@{
    v         = 1
    product   = $Script:Product
    id        = (New-LicenseId)
    licensee  = $name
    org       = ([string]$Org).Trim()
    edition   = ([string]$Edition).Trim()
    issuedAt  = $issued
    expiresAt = $exp
    machine   = $(if ($machine) { $machine } else { $null })
    features  = @("app")
    note      = ([string]$Note).Trim()
  }
  $json = ConvertTo-Json -InputObject $payload -Compress -Depth 5
  $body = [System.Text.Encoding]::UTF8.GetBytes($json)
  $sig = $Script:Key.SignHash((Get-Sha256 $body))
  $token = "v1." + (ConvertTo-B64Url $body) + "." + (ConvertTo-B64Url $sig)
  $check = Test-LicenseText -Text $token
  if (-not $check.Ok) { throw "خودبررسی امضا ناموفق بود: $($check.Error)" }
  return @{ Token = $token; Payload = $payload; Json = $json }
}

function Write-Utf8NoBom {
  param([string]$Path, [string]$Text)
  [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

# --------------------------------------------------------------------------
# آزمون خودکار (بدون رابط گرافیکی — برای CI و راستی‌آزمایی)
# --------------------------------------------------------------------------
$Script:FailCount = 0
function Assert-True {
  param([string]$Name, $Condition, [string]$Detail = "")
  if ($Condition) {
    Write-Host "  [ok]   $Name"
  } else {
    Write-Host "  [FAIL] $Name $Detail"
    $Script:FailCount++
  }
}

function Invoke-SelfTest {
  try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
  Write-Host "SelfTest — مدیر لایسنس صرافی سلطانی (PowerShell بومی)"
  Initialize-Keys
  Assert-True "کلید خصوصی بارگذاری شد" ($null -ne $Script:Key) $Script:KeyError
  Assert-True "کلید عمومی/بررسی‌کننده آماده است" ($null -ne $Script:PubKey)

  # امضا و بررسی رفت‌وبرگشت
  $body = [System.Text.Encoding]::UTF8.GetBytes("selftest-body-" + [DateTimeOffset]::Now.ToUnixTimeMilliseconds())
  $sig = $Script:Key.SignHash((Get-Sha256 $body))
  Assert-True "طول امضا ۶۴ بایت (IEEE-P1363)" ($sig.Length -eq 64) "len=$($sig.Length)"
  Assert-True "امضا رفتوبرگشت درست است" ($Script:PubKey.VerifyHash((Get-Sha256 $body), $sig))

  # صدور و بررسی توکن کامل
  $lic = New-LicenseToken -Name "تست-خودکار" -Org "صرافی سلطانی" -Days 30
  $r = Test-LicenseText -Text $lic.Token
  Assert-True "صدور و بررسی توکن" ([bool]$r.Ok) $r.Error
  if ($r.Ok) { Write-Host "       licensee=$($r.Payload.licensee) id=$($r.Payload.id)" }

  # توکن دستکاری‌شده باید رد شود (کاراکتر آخرِ b64url فقط ۲ بیت معنادار دارد)
  $last = if ($lic.Token.EndsWith("A")) { "Q" } else { "A" }
  $tampered = $lic.Token.Substring(0, $lic.Token.Length - 1) + $last
  Assert-True "توکن دستکاری‌شده رد می‌شود" (-not (Test-LicenseText -Text $tampered).Ok)

  # هَش کد owner (خود کد هرگز در این فایل نیست)
  $h = Get-OwnerCodeHash "selftest"
  Assert-True "هَش کد owner سالم است" ($h -match "^[0-9a-f]{64}$") $h
  Assert-True "کد غلط پذیرفته نمی‌شود" (-not (Test-OwnerCode "definitely-wrong-code"))
  $savedHash = $Script:OwnerHash
  $Script:OwnerHash = Get-OwnerCodeHash "probe-code-123"
  Assert-True "مقایسهٔ کد owner درست کار می‌کند" (Test-OwnerCode "probe-code-123")
  Assert-True "کد متفاوت رد می‌شود" (-not (Test-OwnerCode "probe-code-124"))
  $Script:OwnerHash = $savedHash

  # بررسی فایل بیرونی (مثلاً توکن صادرهٔ پایتون)
  if ($VerifyFile) {
    if (-not (Test-Path -LiteralPath $VerifyFile)) {
      Assert-True "فایل بررسی وجود دارد" $false $VerifyFile
    } else {
      $text = Get-Content -Raw -LiteralPath $VerifyFile
      $rv = Test-LicenseText -Text $text
      Assert-True "بررسی فایل بیرونی ($VerifyFile)" ([bool]$rv.Ok) $rv.Error
      if ($rv.Ok) { Write-Host "       licensee=$($rv.Payload.licensee)" }
    }
  }

  # صدور توکن به فایل (برای بررسی متقابل با پایتون)
  if ($IssueFile) {
    $out = New-LicenseToken -Name "تست-پاورشل" -Org "صرافی سلطانی" -Days 0
    Write-Utf8NoBom -Path $IssueFile -Text ($out.Token + "`n")
    Assert-True "توکن در فایل خروجی نوشته شد" (Test-Path -LiteralPath $IssueFile) $IssueFile
    Write-Host "       issued=$IssueFile"
  }

  if ($Script:FailCount -gt 0) {
    Write-Host "SELFTEST FAILED ($($Script:FailCount) مورد)"
    exit 1
  }
  Write-Host "SELFTEST OK"
  exit 0
}

if ($SelfTest -or $VerifyFile -or $IssueFile) {
  Invoke-SelfTest
}

function Show-Alert {
  param([string]$Message, [string]$Title = "خطا", [string]$Icon = "Error")
  if ($Script:Quiet) { Write-Host "[alert] $Title — $Message"; return }
  [void][System.Windows.Forms.MessageBox]::Show($Message, $Title, "OK", $Icon)
}

# --------------------------------------------------------------------------
# رابط گرافیکی (WinForms — فقط کتابخانه‌های خود ویندوز)
# --------------------------------------------------------------------------
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

Initialize-Keys

$form = New-Object System.Windows.Forms.Form
$form.Text = "مدیر لایسنس صرافی سلطانی"
$form.Size = New-Object System.Drawing.Size(920, 680)
$form.StartPosition = "CenterScreen"
$form.Font = New-Object System.Drawing.Font("Segoe UI", 9.5)
$form.MinimumSize = New-Object System.Drawing.Size(820, 560)

$status = New-Object System.Windows.Forms.StatusStrip
$statusLabel = New-Object System.Windows.Forms.StatusStripStatusLabel
$statusLabel.Spring = $true
$statusLabel.TextAlign = [System.Drawing.ContentAlignment]::MiddleRight
[void]$status.Items.Add($statusLabel)

function Set-Status([string]$Text) { $statusLabel.Text = $Text }

$tabs = New-Object System.Windows.Forms.TabControl
$tabs.Location = New-Object System.Drawing.Point(10, 10)
$tabs.Size = New-Object System.Drawing.Size(884, 590)
$tabs.Anchor = [System.Windows.Forms.AnchorStyles]::Top -bor [System.Windows.Forms.AnchorStyles]::Bottom -bor [System.Windows.Forms.AnchorStyles]::Left -bor [System.Windows.Forms.AnchorStyles]::Right

# ------------------------------------------------------------------ تب صدور
$tabIssue = New-Object System.Windows.Forms.TabPage
$tabIssue.Text = "صدور لایسنس"

function New-RowLabel {
  param($Parent, [string]$Text, [int]$Y, [int]$X = 640, [int]$W = 224)
  $l = New-Object System.Windows.Forms.Label
  $l.Text = $Text
  $l.Location = New-Object System.Drawing.Point($X, $Y)
  $l.Size = New-Object System.Drawing.Size($W, 24)
  $l.TextAlign = [System.Drawing.ContentAlignment]::MiddleRight
  [void]$Parent.Controls.Add($l)
  return $l
}
function New-RowBox {
  param($Parent, [int]$Y, [int]$W = 600, [int]$X = 24)
  $t = New-Object System.Windows.Forms.TextBox
  $t.Location = New-Object System.Drawing.Point($X, $Y)
  $t.Size = New-Object System.Drawing.Size($W, 24)
  [void]$Parent.Controls.Add($t)
  return $t
}

[void](New-RowLabel $tabIssue "نام دارنده / مشتری *" 18)
$txtName = New-RowBox $tabIssue 18
[void](New-RowLabel $tabIssue "نام سازمان / شرکت" 54)
$txtOrg = New-RowBox $tabIssue 54
[void](New-RowLabel $tabIssue "ویرایش" 90)
$cmbEdition = New-Object System.Windows.Forms.ComboBox
$cmbEdition.Location = New-Object System.Drawing.Point(24, 90)
$cmbEdition.Size = New-Object System.Drawing.Size(220, 24)
$cmbEdition.DropDownStyle = "DropDownList"
[void]$cmbEdition.Items.AddRange(@("owner", "pro", "standard"))
$cmbEdition.SelectedIndex = 1
[void]$tabIssue.Controls.Add($cmbEdition)
[void](New-RowLabel $tabIssue "مدت اعتبار (روز) — ۰ یعنی دائمی" 126)
$numDays = New-Object System.Windows.Forms.NumericUpDown
$numDays.Location = New-Object System.Drawing.Point(24, 126)
$numDays.Size = New-Object System.Drawing.Size(120, 24)
$numDays.Minimum = 0
$numDays.Maximum = 3650
$numDays.Value = 0
[void]$tabIssue.Controls.Add($numDays)
[void](New-RowLabel $tabIssue "کد دستگاه (اختیاری)" 162)
$txtMachine = New-RowBox $tabIssue 162
[void](New-RowLabel $tabIssue "یادداشت" 198)
$txtNote = New-RowBox $tabIssue 198

$btnIssue = New-Object System.Windows.Forms.Button
$btnIssue.Text = "صدور و ذخیره"
$btnIssue.Location = New-Object System.Drawing.Point(640, 236)
$btnIssue.Size = New-Object System.Drawing.Size(224, 32)
[void]$tabIssue.Controls.Add($btnIssue)

$btnClearIssue = New-Object System.Windows.Forms.Button
$btnClearIssue.Text = "پاک کردن فرم"
$btnClearIssue.Location = New-Object System.Drawing.Point(470, 236)
$btnClearIssue.Size = New-Object System.Drawing.Size(150, 32)
[void]$tabIssue.Controls.Add($btnClearIssue)

$btnCopyToken = New-Object System.Windows.Forms.Button
$btnCopyToken.Text = "کپی توکن"
$btnCopyToken.Location = New-Object System.Drawing.Point(320, 236)
$btnCopyToken.Size = New-Object System.Drawing.Size(130, 32)
[void]$tabIssue.Controls.Add($btnCopyToken)

$btnOpenOut = New-Object System.Windows.Forms.Button
$btnOpenOut.Text = "باز کردن پوشهٔ لایسنس"
$btnOpenOut.Location = New-Object System.Drawing.Point(24, 236)
$btnOpenOut.Size = New-Object System.Drawing.Size(180, 32)
[void]$tabIssue.Controls.Add($btnOpenOut)

$txtIssueResult = New-Object System.Windows.Forms.TextBox
$txtIssueResult.Location = New-Object System.Drawing.Point(24, 278)
$txtIssueResult.Size = New-Object System.Drawing.Size(840, 270)
$txtIssueResult.Multiline = $true
$txtIssueResult.ReadOnly = $true
$txtIssueResult.ScrollBars = "Vertical"
$txtIssueResult.Font = New-Object System.Drawing.Font("Consolas", 10)
$txtIssueResult.WordWrap = $false
[void]$tabIssue.Controls.Add($txtIssueResult)

# ------------------------------------------------------------------ تب بررسی
$tabVerify = New-Object System.Windows.Forms.TabPage
$tabVerify.Text = "بررسی لایسنس"

$lblVerifyIn = New-Object System.Windows.Forms.Label
$lblVerifyIn.Text = "متن لایسنس (.license.txt / توکن v1) یا کد owner:"
$lblVerifyIn.Location = New-Object System.Drawing.Point(24, 14)
$lblVerifyIn.Size = New-Object System.Drawing.Size(840, 22)
$lblVerifyIn.TextAlign = [System.Drawing.ContentAlignment]::MiddleRight
[void]$tabVerify.Controls.Add($lblVerifyIn)

$txtVerifyIn = New-Object System.Windows.Forms.TextBox
$txtVerifyIn.Location = New-Object System.Drawing.Point(24, 40)
$txtVerifyIn.Size = New-Object System.Drawing.Size(840, 130)
$txtVerifyIn.Multiline = $true
$txtVerifyIn.ScrollBars = "Vertical"
$txtVerifyIn.Font = New-Object System.Drawing.Font("Consolas", 10)
$txtVerifyIn.WordWrap = $false
[void]$tabVerify.Controls.Add($txtVerifyIn)

$lblDevice = New-Object System.Windows.Forms.Label
$lblDevice.Text = "کد دستگاه (برای بررسی قید دستگاه، اختیاری):"
$lblDevice.Location = New-Object System.Drawing.Point(460, 182)
$lblDevice.Size = New-Object System.Drawing.Size(404, 24)
$lblDevice.TextAlign = [System.Drawing.ContentAlignment]::MiddleRight
[void]$tabVerify.Controls.Add($lblDevice)

$txtVerifyDevice = New-Object System.Windows.Forms.TextBox
$txtVerifyDevice.Location = New-Object System.Drawing.Point(24, 182)
$txtVerifyDevice.Size = New-Object System.Drawing.Size(300, 24)
$txtVerifyDevice.Font = New-Object System.Drawing.Font("Consolas", 10)
[void]$tabVerify.Controls.Add($txtVerifyDevice)

$btnVerify = New-Object System.Windows.Forms.Button
$btnVerify.Text = "بررسی"
$btnVerify.Location = New-Object System.Drawing.Point(714, 218)
$btnVerify.Size = New-Object System.Drawing.Size(150, 32)
[void]$tabVerify.Controls.Add($btnVerify)

$btnClearVerify = New-Object System.Windows.Forms.Button
$btnClearVerify.Text = "پاک کردن"
$btnClearVerify.Location = New-Object System.Drawing.Point(554, 218)
$btnClearVerify.Size = New-Object System.Drawing.Size(140, 32)
[void]$tabVerify.Controls.Add($btnClearVerify)

$txtVerifyResult = New-Object System.Windows.Forms.TextBox
$txtVerifyResult.Location = New-Object System.Drawing.Point(24, 262)
$txtVerifyResult.Size = New-Object System.Drawing.Size(840, 286)
$txtVerifyResult.Multiline = $true
$txtVerifyResult.ReadOnly = $true
$txtVerifyResult.ScrollBars = "Vertical"
$txtVerifyResult.Font = New-Object System.Drawing.Font("Segoe UI", 10)
$txtVerifyResult.WordWrap = $true
[void]$tabVerify.Controls.Add($txtVerifyResult)

# ------------------------------------------------------------------ تب فهرست
$tabList = New-Object System.Windows.Forms.TabPage
$tabList.Text = "فهرست لایسنس‌ها"

$btnRefresh = New-Object System.Windows.Forms.Button
$btnRefresh.Text = "تازه‌سازی"
$btnRefresh.Location = New-Object System.Drawing.Point(714, 12)
$btnRefresh.Size = New-Object System.Drawing.Size(150, 30)
[void]$tabList.Controls.Add($btnRefresh)

$btnOpenSelected = New-Object System.Windows.Forms.Button
$btnOpenSelected.Text = "باز کردن فایل انتخابی"
$btnOpenSelected.Location = New-Object System.Drawing.Point(500, 12)
$btnOpenSelected.Size = New-Object System.Drawing.Size(190, 30)
[void]$tabList.Controls.Add($btnOpenSelected)

$btnOpenListDir = New-Object System.Windows.Forms.Button
$btnOpenListDir.Text = "باز کردن پوشه"
$btnOpenListDir.Location = New-Object System.Drawing.Point(24, 12)
$btnOpenListDir.Size = New-Object System.Drawing.Size(150, 30)
[void]$tabList.Controls.Add($btnOpenListDir)

$list = New-Object System.Windows.Forms.ListView
$list.Location = New-Object System.Drawing.Point(24, 52)
$list.Size = New-Object System.Drawing.Size(840, 496)
$list.View = "Details"
$list.FullRowSelect = $true
$list.GridLines = $true
$list.RightToLeft = "Yes"
$list.Anchor = [System.Windows.Forms.AnchorStyles]::Top -bor [System.Windows.Forms.AnchorStyles]::Bottom -bor [System.Windows.Forms.AnchorStyles]::Left -bor [System.Windows.Forms.AnchorStyles]::Right
[void]$list.Columns.Add("شناسه", 170)
[void]$list.Columns.Add("دارنده", 160)
[void]$list.Columns.Add("سازمان", 140)
[void]$list.Columns.Add("ویرایش", 80)
[void]$list.Columns.Add("انقضا", 110)
[void]$list.Columns.Add("کد دستگاه", 160)
[void]$tabList.Controls.Add($list)

[void]$tabs.Controls.Add($tabIssue)
[void]$tabs.Controls.Add($tabVerify)
[void]$tabs.Controls.Add($tabList)
[void]$form.Controls.Add($tabs)
[void]$form.Controls.Add($status)
$form.Add_Resize({
  $tabs.Size = New-Object System.Drawing.Size(($form.ClientSize.Width - 20), ($form.ClientSize.Height - 70))
})

# ------------------------------------------------------------------ رفتارها
function Get-RegistryRows {
  $path = Join-Path $Script:OutDir "registry.json"
  if (-not (Test-Path -LiteralPath $path)) { return @() }
  $raw = Get-Content -Raw -LiteralPath $path -Encoding UTF8
  if (-not $raw -or -not $raw.Trim()) { return @() }
  return @($raw | ConvertFrom-Json)
}

function Save-RegistryRows {
  param($Rows)
  if (-not (Test-Path -LiteralPath $Script:OutDir)) { [void](New-Item -ItemType Directory -Path $Script:OutDir) }
  $path = Join-Path $Script:OutDir "registry.json"
  $json = ConvertTo-Json -InputObject @($Rows) -Depth 6
  Write-Utf8NoBom -Path $path -Text ($json + "`n")
}

function Refresh-List {
  $list.BeginUpdate()
  $list.Items.Clear()
  try {
    $rows = Get-RegistryRows
    foreach ($r in ($rows | Sort-Object -Property issuedAt -Descending)) {
      $exp = if ($r.expiresAt) { ([DateTimeOffset]::Parse($r.expiresAt)).ToLocalTime().ToString("yyyy/MM/dd") } else { "دائمی" }
      $item = New-Object System.Windows.Forms.ListViewItem([string]$r.id)
      [void]$item.SubItems.Add([string]$r.licensee)
      [void]$item.SubItems.Add($(if ($r.org) { [string]$r.org } else { "—" }))
      [void]$item.SubItems.Add($(if ($r.edition) { [string]$r.edition } else { "—" }))
      [void]$item.SubItems.Add($exp)
      [void]$item.SubItems.Add($(if ($r.machine) { [string]$r.machine } else { "بدون قید" }))
      $item.Tag = $r.tokenFile
      [void]$list.Items.Add($item)
    }
  } catch {
    Set-Status "خطا در خواندن فهرست: $($_.Exception.Message)"
  }
  $list.EndUpdate()
}

function Invoke-IssueAction {
  try {
    if (-not $Script:Key) {
      Show-Alert "کلید خصوصی (keys/private.pem) پیدا نشد.`nآن را از پشتیبان رمزگذاری‌شده بازیابی کنید (راهنمای README) و دوباره اجرا کنید." "کلید نیست" "Warning"
      return
    }
    $name = $txtName.Text.Trim()
    if (-not $name) {
      Show-Alert "نام دارندهٔ لایسنس را وارد کنید." "صدور لایسنس" "Warning"
      return
    }
    $days = [int]$numDays.Value
    $issued = New-LicenseToken -Name $name -Org $txtOrg.Text -Edition $cmbEdition.SelectedItem.ToString() `
      -Days $days -Machine $txtMachine.Text -Note $txtNote.Text
    $safe = ($name -replace "[^\w\u0600-\u06FF-]+", "-")
    if ($safe.Length -gt 40) { $safe = $safe.Substring(0, 40) }
    $base = "$($issued.Payload.id)-$safe"
    if (-not (Test-Path -LiteralPath $Script:OutDir)) { [void](New-Item -ItemType Directory -Path $Script:OutDir) }
    $tokenFile = Join-Path $Script:OutDir "$base.license.txt"
    $jsonFile = Join-Path $Script:OutDir "$base.license.json"
    Write-Utf8NoBom -Path $tokenFile -Text ($issued.Token + "`n")
    Write-Utf8NoBom -Path $jsonFile -Text ((ConvertTo-Json -InputObject @{ token = $issued.Token; payload = $issued.Payload } -Depth 6) + "`n")

    $rows = @(Get-RegistryRows)
    $row = [ordered]@{}
    foreach ($k in $issued.Payload.Keys) { $row[$k] = $issued.Payload[$k] }
    $row["tokenFile"] = $tokenFile
    $row["jsonFile"] = $jsonFile
    $rows += [pscustomobject]$row
    Save-RegistryRows -Rows $rows

    $Script:LastToken = $issued.Token
    $expText = if ($days -gt 0) { "$days روز" } else { "دائمی" }
    $txtIssueResult.Text = @"
✔ لایسنس با موفقیت صادر شد.

شناسه      : $($issued.Payload.id)
دارنده     : $($issued.Payload.licensee)
سازمان     : $($issued.Payload.org)
ویرایش     : $($issued.Payload.edition)
انقضا      : $expText
کد دستگاه  : $(if ($issued.Payload.machine) { $issued.Payload.machine } else { "بدون قید دستگاه" })

فایل متنی  : $tokenFile
فایل JSON  : $jsonFile

توکن (برای صفحهٔ فعال‌سازی):
$($issued.Token)
"@
    Refresh-List
    Set-Status "لایسنس $($issued.Payload.id) صادر و ذخیره شد"
  } catch {
    Show-Alert "خطا در صدور لایسنس:`n$($_.Exception.Message)" "خطا" "Error"
    Set-Status "صدور انجام نشد"
  }
}
$btnIssue.Add_Click({ Invoke-IssueAction })

$btnClearIssue.Add_Click({
  $txtName.Text = ""
  $txtOrg.Text = ""
  $txtMachine.Text = ""
  $txtNote.Text = ""
  $cmbEdition.SelectedIndex = 1
  $numDays.Value = 0
  $txtIssueResult.Text = ""
})

$btnCopyToken.Add_Click({
  if (-not $Script:LastToken) {
    Show-Alert "اول یک لایسنس صادر کنید." "کپی توکن" "Information"
    return
  }
  try {
    [System.Windows.Forms.Clipboard]::SetText($Script:LastToken)
    Set-Status "توکن در حافظه کپی شد"
  } catch {
    Set-Status "کپی ناموفق بود"
  }
})

$btnOpenOut.Add_Click({
  try {
    if (-not (Test-Path -LiteralPath $Script:OutDir)) { [void](New-Item -ItemType Directory -Path $Script:OutDir) }
    Start-Process -FilePath $Script:OutDir
  } catch { Set-Status "باز کردن پوشه ناموفق بود" }
})

function Invoke-VerifyAction {
  try {
    $text = $txtVerifyIn.Text
    if (-not $text.Trim()) {
      Show-Alert "متن لایسنس یا کد owner را وارد کنید." "بررسی لایسنس" "Information"
      return
    }
    if (Test-OwnerCode $text) {
      $txtVerifyResult.Text = @"
✔ کد owner معتبر است — فعال‌سازی دائمی «بهترین نسخه» روی هر دستگاه.

شناسه      : OWNER
دارنده     : مالک سیستم
سازمان     : صرافی سلطانی
ویرایش     : owner
انقضا      : دائمی
یادداشت    : فعال‌سازی دائمی با کد owner
"@
      Set-Status "کد owner معتبر — فعال‌سازی دائمی"
      return
    }
    $r = Test-LicenseText -Text $text -Device $txtVerifyDevice.Text.Trim()
    if (-not $r.Ok) {
      $txtVerifyResult.Text = "✖ $($r.Error)"
      Set-Status "لایسنس معتبر نیست"
      return
    }
    $p = $r.Payload
    $exp = if ($p.expiresAt) { ([DateTimeOffset]::Parse($p.expiresAt)).ToLocalTime().ToString("yyyy/MM/dd") } else { "دائمی" }
    $txtVerifyResult.Text = @"
✔ امضای لایسنس معتبر است.

شناسه      : $($p.id)
دارنده     : $($p.licensee)
سازمان     : $(if ($p.org) { $p.org } else { "—" })
ویرایش     : $($p.edition)
صادر       : $($p.issuedAt)
انقضا      : $exp
کد دستگاه  : $(if ($p.machine) { $p.machine } else { "بدون قید دستگاه" })
یادداشت    : $(if ($p.note) { $p.note } else { "—" })
"@
    Set-Status "لایسنس معتبر است"
  } catch {
    $txtVerifyResult.Text = "✖ $($_.Exception.Message)"
    Set-Status "بررسی ناموفق بود"
  }
}
$btnVerify.Add_Click({ Invoke-VerifyAction })

$btnClearVerify.Add_Click({
  $txtVerifyIn.Text = ""
  $txtVerifyDevice.Text = ""
  $txtVerifyResult.Text = ""
})

$btnRefresh.Add_Click({ Refresh-List; Set-Status "فهرست تازه شد" })

$btnOpenListDir.Add_Click({
  try {
    if (-not (Test-Path -LiteralPath $Script:OutDir)) { [void](New-Item -ItemType Directory -Path $Script:OutDir) }
    Start-Process -FilePath $Script:OutDir
  } catch { Set-Status "باز کردن پوشه ناموفق بود" }
})

function Open-SelectedLicense {
  if ($list.SelectedItems.Count -le 0) {
    Show-Alert "یک ردیف را انتخاب کنید." "فهرست" "Information"
    return
  }
  $path = $list.SelectedItems[0].Tag
  if ($path -and (Test-Path -LiteralPath $path)) {
    try { Start-Process -FilePath $path } catch { Set-Status "باز کردن فایل ناموفق بود" }
  } else {
    Set-Status "فایل لایسنس پیدا نشد"
  }
}
$btnOpenSelected.Add_Click({ Open-SelectedLicense })
$list.Add_DoubleClick({ Open-SelectedLicense })

$form.Add_Shown({
  Refresh-List
  if ($Script:Key) {
    Set-Status "کلید خصوصی آماده است · کلیدها: $($Script:KeyDir)"
  } else {
    Set-Status "⚠ $($Script:KeyError)"
  }
})

if ($UiProbe) {
  try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
  $Script:Quiet = $true
  $Script:OutDir = Join-Path ([System.IO.Path]::GetTempPath()) ("lm-probe-" + [Guid]::NewGuid().ToString("N"))
  $probeError = ""
  try {
    Assert-True "ساخت پنجره و کنترل‌ها" ($null -ne $form)
    Refresh-List
    $txtName.Text = "تست-پنجره"
    $txtOrg.Text = "آزمون"
    $cmbEdition.SelectedIndex = 1
    $numDays.Value = 0
    Invoke-IssueAction
    Assert-True "صدور از طریق فرم" ($Script:LastToken -ne "")
    Assert-True "فایل لایسنس نوشته شد" (Test-Path -LiteralPath $Script:OutDir)
    $txtVerifyIn.Text = $Script:LastToken
    Invoke-VerifyAction
    Assert-True "بررسی از طریق فرم" ($txtVerifyResult.Text -like "*✔*") $txtVerifyResult.Text
    $savedHash = $Script:OwnerHash
    $Script:OwnerHash = Get-OwnerCodeHash "probe-code-123"
    Assert-True "کد owner در مسیر فرم پذیرفته می‌شود" ((Test-OwnerCode "probe-code-123") -and (-not (Test-OwnerCode "nope-124")))
    $Script:OwnerHash = $savedHash
  } catch {
    $probeError = "$($_.Exception.Message)`n$($_.ScriptStackTrace)"
  }
  if ($probeError) { Write-Host "UIPROBE ERROR: $probeError"; exit 1 }
  if ($Script:FailCount -gt 0) { Write-Host "UIPROBE FAILED ($($Script:FailCount))"; exit 1 }
  Write-Host "UIPROBE OK"
  exit 0
}

try {
  [void][System.Windows.Forms.Application]::Run($form)
} catch {
  Show-Alert "خطای غیرمنتظره:`n$($_.Exception.Message)" "مدیر لایسنس" "Error"
  exit 1
}
exit 0
