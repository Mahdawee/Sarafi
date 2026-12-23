/**
 * کلید عمومی لایسنس — کلید خصوصی فقط در ابزار مدیر لایسنس
 * (`license-manager/keys/private.pem`) است و در بستهٔ برنامه نیست.
 *
 * این کلید برای همهٔ نسخه‌های برنامه ثابت است؛ لایسنس‌های صادرشده با
 * کلید خصوصی متناظر، در همهٔ نسخه‌ها معتبر می‌مانند.
 */
export const LICENSE_PRODUCT = "sarafi-soltani";
export const LICENSE_VERSION = 1;
export const LICENSE_PUBLIC_KEY_SPKI = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEn7t63nt/7Jqln683tv/2mzjCDSWGLAse2/cIkxc7LPHInJwvktdC/mfsNG96jvxHfqgfWg6fpogUvdJWoCv2mQ==";
export const LICENSE_STORAGE_KEY = "soltani.license.v1";
export const DEVICE_STORAGE_KEY = "soltani.device.v1";

/**
 * کد owner — فعال‌سازی دائمی «بهترین نسخه» روی هر دستگاه، بدون فایل لایسنس.
 * فقط هَش آن اینجا می‌ماند؛ خود کد هرگز در کد برنامه یا مخزن نیست.
 * برای تغییر کد: هَش تازه را ابزار مدیر لایسنس بسازد و همین مقدار را جایگزین کند.
 */
export const OWNER_CODE_CONTEXT = "sarafi-owner-v1";
export const OWNER_CODE_SHA256 = "b68f9f71e2095ae43b424e0fcedd08332e0ded0959b7e170ee69234d5e0839ce";
export const OWNER_STORAGE_KEY = "soltani.owner.v1";
