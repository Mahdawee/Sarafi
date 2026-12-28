// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { backupFileName, isBackupDue, BACKUP_AUTO_INTERVAL_MS, BACKUP_RETENTION, getFullBackupConfig, saveFullBackupConfig } from "../src/lib/fullBackup";

describe("full backup scheduling helpers", () => {
  it("builds sortable file names matching the pruning pattern", () => {
    const a = backupFileName(new Date(2026, 11, 9, 3, 0, 5));
    const b = backupFileName(new Date(2026, 11, 10, 3, 0, 0));
    expect(a).toBe("sarafi-backup-20261209-030005.sbk");
    expect(/^sarafi-backup-\d{8}-\d{6}\.sbk$/.test(a)).toBe(true);
    expect(a < b).toBe(true);
  });

  it("is due when never run, and after 24h only", () => {
    const now = Date.parse("2026-12-28T12:00:00Z");
    expect(isBackupDue(null, now)).toBe(true);
    expect(isBackupDue(new Date(now - BACKUP_AUTO_INTERVAL_MS + 60_000).toISOString(), now)).toBe(false);
    expect(isBackupDue(new Date(now - BACKUP_AUTO_INTERVAL_MS).toISOString(), now)).toBe(true);
    expect(isBackupDue("not-a-date", now)).toBe(true);
  });

  it("keeps 7 copies and stores config without the passphrase", () => {
    expect(BACKUP_RETENTION).toBe(7);
    saveFullBackupConfig({ folder: "D:\\Backups", autoEnabled: true });
    const cfg = getFullBackupConfig();
    expect(cfg.folder).toBe("D:\\Backups");
    expect(JSON.stringify(cfg)).not.toMatch(/passphrase|pass/i);
  });
});
