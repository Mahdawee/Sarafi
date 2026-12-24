# SARAFI — سیستم صرافی (SarafMaster clone)

## قواعد مالی فعلی (خلاصهٔ تصویب‌شده — سپتامبر ۲۰۲۶)
- **ارز ‌محور**: همهٔ گزارش‌ها/محاسبات سراسری به ارز ‌محور تنظیم‌شده در صفحه اسعار تبدیل می‌شوند («معادل/بلانس ارز ‌محور»). هر ارز یک فلگ «بالاتر از ارز ‌محور است» دارد و سلکتور ضرب/تقسیم که بود حذف شده؛ جهت تبدیل اتوماتیک است («مبنای عدد ورودی» حفظ است: عدد تایپ‌شده تغییر نمی‌کند، طرف دیگر با همان جهت ×/÷ محاسبه می‌شود).
- **تبادل در ورودی جمع/بنام**: ارسال ارز برابر (برد/رسید) ممنوع (ژورنال، تبادلهٔ حواله‌ای، تبادله). جمع‌تبادل: رسید→مشتری+ و برد→شرکت+ ؛ بنام‌تبادل: برد→مشتری− و رسید→شرکت−. کیش/صندوق بدون تغییر.
- **کمیشن انتقالات**: برد→شرکت+ و بنام‌حساب− ؛ رسید→جمع‌حساب+ و شرکت− (به ارز معامله؛ در دفتر، استیتمنت با نمبر معامله، س‌و‌ز و فهرست کمیشن‌ها). کمیشن حواله ارسالی/دریافتی فعلاً فقط در «عاید کمیشن»/فهرست است — بدون اثر روی بلانس (تصمیم در انتظار صاحب سیستم).
- **نمبر معامله**: تکرار آزاد است؛ بعد از هر ردیف در لیست ثبت، نمبر بعدی خودکار +۱. لیست ثبت انتقالات «گروه به اساس» (بنام‌حساب/جمع‌حساب/ارز) + جمع‌فرعی هر ارز (شامل کمیشن‌ها) دارد.
- **Opening**: به‌تنهایی معامله نیست — مشتری فقط‌با-Opening حذف می‌شود و ردیف‌های Opening همراهش پاک می‌گردند.

تکنالوژی‌ها (مطابق سیستم اصلی):
- PHP 8 + SQLite (بدون نیاز به Composer — روی XAMPP مستقیم اجرا می‌شود)
- Bootstrap 5 RTL، jQuery، DataTables، Select2، SweetAlert2، Moment.js، Font Awesome — **همه داخل خود پروژه (`assets/vendor/`)، بدون نیاز به اینترنت**
- معماری مشابه Laravel: روتر + صفحات + APIهای JSON

## اجرا — کاملاً محلی/آفلاین ✅

> هیچ فایل اینترنتی (CDN) لود نمی‌شود؛ روی هر لپتاپی — حتی بدون اینترنت — باز می‌شود.
> کافی است **کل پوشه پروژه** را کپی کنید (مهم: پوشه `assets/vendor/` جا نماند).

### راه ۱ — دابل‌کلیک (پیشنهاد می‌شود)
1. فایل `start-sarafi.bat` را دابل‌کلیک کنید (خودش PHP و یک پورت آزاد را پیدا می‌کند و مرورگر را باز می‌کند)
2. آدرس واقعی همان لحظه در پنجره نوشته می‌شود — معمولاً: `http://127.0.0.1:8899/index.php?page=dashboard`
3. اگر خطا داد، متن خطا راه‌حل را می‌گوید (نصب XAMPP، فعال‌کردن pdo_sqlite، بستن سرور قبلی، کپی کامل پوشه و…)

### راه ۲ — دستی با XAMPP
```
cd /d "C:\مسیر\REAL-SARAFI"
"C:\xampp\php\php.exe" -S 127.0.0.1:8899 router.php
```
بعد باز کنید: `http://127.0.0.1:8899/index.php?page=dashboard`

### راه ۳ — روی XAMPP (Apache)
1. پوشه پروژه را کپی کنید به `C:\xampp\htdocs\sarafi`
2. Apache را از XAMPP Control Panel روشن کنید
3. باز کنید: `http://localhost/sarafi/index.php?page=dashboard`

دیتابیس خودکار ساخته می‌شود: `data/sarafi.db` (بکاپ از صفحه تنظیمات).

## ورود (جدید)
- `admin` / `admin123` — مدیر (دسترسی کامل + یوزرها + نرخ‌ها)
- `viewer` / `viewer123` — ناظر (فقط خواندن؛ دکمه‌های ثبت غیرفعال و APIها 403)
- خروج از دکمه بالای صفحه. بدون لاگین همه صفحات به `?page=login` می‌روند.

## امکانات جدید
- **فکس** (`?page=fax`): فلتر نوع/تاریخ/وضعیت، انتخاب با چک‌باکس، چاپ تمیز (`fax_print`) با مجموع و جای امضا/مهر
- **ایمپورت CSV** (`?page=import`): مشتریان، ژورنال، حواله ارسالی/دریافتی، انتقالات + فایل نمونه در `samples/` — حساب با کود، ارز با کود یا نام فارسی
- **یوزرها** (`?page=users`، فقط ادمین): ساخت/حذف یوزر با نقش
- داشبورد: دخل/کیش، قرض، طلب، حواله نااجرا + بلانس‌شیت + فعالیت‌ها
- لیست‌ها با استایل اصلی: فیلترکارت، جدول سر هلویی، بج نارنجی ساعت، قرص وضعیت، Set Columns، اکسپورت Print/Copy/Excel/CSV/PDF
- **ورود چندگانه (Add به لیست → ثبت در آخر)** برای هر ۴ پاپاپ:
  1. ارسال حواله (sentHawalaModal)
  2. دریافت حواله (recHawalaModal) + دکمه **پاس** گروهی به حساب
  3. جمع/بنام ژورنال (journalModal — بنام/جمع، ردیف صورتی/فیروزه‌ای)
  4. انتقالات (transactionModal + وضعیت تایید)
- تبادله با خرید/فروش حساب، نرخ روزانه D/Rate، مفاد خودکار، سند
- روزنامچه با نوار کیش امروز/دیروز + دو جدول جمع/بنام
- مشتریان: فرم کامل (موجودی بنام/جمع هر ۱۸ ارز + آپلود عکس/تذکره/امضا + دسترسی آنلاین) و لیست سر فیروزه‌ای
- ترازنامه: عمومی، بر اساس دالر، جمع/بنام، نمایندگی‌ها، سود و زیان، خورد
- مصارف + شاخه‌های مصارف
- تنظیمات: بکپ/بازگردانی، زبان، فونت و رنگ (اعمال زنده)، چینل‌ها، حساب خرج، شعبات، سینک JSON، اسعار، نرخ گل صبح، تقویم، شرکا، نماینده‌گان

## تست شده
- هر ۱۲ صفحه HTTP 200
- هر ۴ API چندگانه با ۱–۲ ردیف تست و موفق بود


### Private receipt documents / web-server setup

Single received-hawala execution stores optional ID/photo/fingerprint/signature
attachments as SQLite BLOBs, **not public upload files**. Full `.db` backups include
these sensitive documents and are administrator-only; keep backups private and
encrypted at rest. JSON/CSV are data interchange, not complete document backups.

- Windows launcher uses `router.php` to block direct access to `data/` except
  existing public `data/uploads/` images. Start PHP manually with the same router:
  `php -S 127.0.0.1:8899 -t . router.php`.
- Apache: allow the committed `data/.htaccess` and `data/uploads/.htaccess` access
  rules (`AllowOverride AuthConfig`). Never expose database/backups statically.
- Nginx or other servers: explicitly deny `/data/` and allow only the existing
  `/data/uploads/` image directory. Verify `/data/sarafi.db`, WAL files and
  `/data/backups/` return 403/404 before using identity documents.
- Keep the PHP timezone and host OS timezone consistent for registration and
  bulk-execution timestamps.
- PHP upload limits: each attachment ≤2 MiB; combined ≤10 MiB. Set
  `upload_max_filesize=2M`, `post_max_size=12M` or higher and
  `max_file_uploads=6` or higher. Missing/partial uploads are rejected, not ignored.
- Fingerprint attachments are documentary files only; no biometric matching.
- Deleting/resetting a hawala also removes its attached execution records/files.
  Cancelling/restoring a hawala preserves execution history for audit.
