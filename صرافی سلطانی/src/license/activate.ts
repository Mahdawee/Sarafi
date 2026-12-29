import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../db/database";
import {
  currentDeviceCode, deviceSeedId, makeOwnerActivation, ownerCodeMatches,
  saveLicenseText, saveOwnerActivation, verifyLicense,
} from "./license";

/**
 * فعال‌سازی لایسنس یا کد owner از یک متن ورودی.
 * همان مسیر در تنظیمات و در راه‌اندازی اول استفاده می‌شود تا رفتار یکسان بماند:
 * در دسکتاپ/موبایل، فعال‌سازی در لایهٔ Rust ذخیره و راستی‌آزمایی می‌شود.
 */
export async function activateLicenseText(raw: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const text = String(raw || "").trim();
  if (!text) return { ok: false, error: "متن لایسنس خالی است" };
  try {
    if (await ownerCodeMatches(text)) {
      if (isTauri()) {
        await invoke("activation_save", { deviceId: deviceSeedId(), ownerInput: text });
      }
      saveOwnerActivation(makeOwnerActivation());
      return { ok: true };
    }
    const code = await currentDeviceCode();
    const res = await verifyLicense(text, code);
    if (!res.ok || !res.payload) return { ok: false, error: res.error || "لایسنس معتبر نیست" };
    if (isTauri()) {
      await invoke("activation_save", { deviceId: deviceSeedId(), token: text });
    }
    saveLicenseText(text);
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}
