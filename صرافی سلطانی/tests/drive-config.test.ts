// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { validateClientId, saveGoogleClientId, getGoogleClientId, clearGoogleClientId, isDriveConfigured } from "../src/lib/driveConfig";

describe("Google Client ID setup inside the app", () => {
  beforeEach(() => clearGoogleClientId());

  it("accepts only Google client ids", () => {
    expect(validateClientId("123456-abc_def.apps.googleusercontent.com")).toBe(null); // underscore not allowed
    expect(validateClientId("123456-abcdef.apps.googleusercontent.com")).toBe("123456-abcdef.apps.googleusercontent.com");
    expect(validateClientId("  123456-abcdef.apps.googleusercontent.com  ")).toBe("123456-abcdef.apps.googleusercontent.com");
    expect(validateClientId("GOCSPX-secretlooking")).toBe(null);
    expect(validateClientId("")).toBe(null);
  });

  it("saves, reads and reports configured state", () => {
    expect(isDriveConfigured()).toBe(false);
    const r = saveGoogleClientId("123456-abcdef.apps.googleusercontent.com");
    expect(r.ok).toBe(true);
    expect(getGoogleClientId()).toBe("123456-abcdef.apps.googleusercontent.com");
    expect(isDriveConfigured()).toBe(true);
  });

  it("rejects invalid input without saving", () => {
    expect(saveGoogleClientId("GOCSPX-xyz").ok).toBe(false);
    expect(isDriveConfigured()).toBe(false);
  });
});

import { saveDriveAccount, getSavedDriveAccount, getNeedsReconnect, setNeedsReconnect } from "../src/lib/driveConfig";
describe("account and reconnect state (display only)", () => {
  it("stores only the email and name, and clears on sign-out", () => {
    saveDriveAccount({ email: "customer@example.com", name: "مشتری" });
    expect(getSavedDriveAccount()).toEqual({ email: "customer@example.com", name: "مشتری" });
    expect(localStorage.getItem("sarafi.drive.account.v1")).not.toMatch(/token/i);
    saveDriveAccount(null);
    expect(getSavedDriveAccount()).toBeNull();
  });

  it("tracks the reconnect-needed flag", () => {
    setNeedsReconnect(true);
    expect(getNeedsReconnect()).toBe(true);
    setNeedsReconnect(false);
    expect(getNeedsReconnect()).toBe(false);
  });
});
