import "server-only";

import { stat, unlink } from "node:fs/promises";
import path from "node:path";

import { backupsDir, listBackups, writeBackup } from "@/lib/backups";
import { dayOf } from "@/lib/calendar-view";
import { env } from "@/lib/env";
import { logServerError } from "@/lib/log";
import { loadSettings, saveSettings } from "@/lib/settings-data";
import { lastKnownTimeZone } from "@/lib/time-zone";

import { isNight } from "@/lib/schedule/night";

// Nightly backups (E10-7, SET-10): while "Nightly backups" is on, one export
// is written each night, and backups older than DOSSIER_BACKUP_RETENTION_DAYS
// are removed. Run from the schedule endpoint (ADR-0003), which may be called
// late, twice or not at all: a night's backup is written once, and only in
// the night in the Owner's time zone, so a computer that's off at night, or a
// call from a server in another zone, still gets its one.

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a nightly backup should be written now: it's night in `timeZone`,
 * and the last nightly backup (if any) wasn't written on this day there.
 */
export function backupDue(now: Date, timeZone: string, lastBackup: Date | null): boolean {
  if (!isNight(now, timeZone)) return false;
  return !lastBackup || dayOf(lastBackup, timeZone) !== dayOf(now, timeZone);
}

/** Deletes backups older than the retention; returns how many went. */
export async function pruneBackups(now: Date, days = env.DOSSIER_BACKUP_RETENTION_DAYS): Promise<number> {
  const cutoff = now.getTime() - days * DAY_MS;
  const old = (await listBackups()).filter((backup) => backup.modified.getTime() < cutoff);
  await Promise.all(old.map((backup) => unlink(path.join(backupsDir(), backup.name)).catch(() => {})));
  return old.length;
}

/**
 * One night's run: a backup if they're on, then tidying up. A failure is
 * kept in Settings, so the row can show it, and cleared by the next success.
 */
export async function runNightlyBackup(now = new Date()): Promise<"written" | "off"> {
  if (!(await loadSettings()).nightlyBackup) return "off";
  try {
    await writeBackup("nightly", now);
    await pruneBackups(now);
    await saveSettings({ backupProblem: null });
    return "written";
  } catch (error) {
    logServerError("nightly backup", error);
    await saveSettings({ backupProblem: error instanceof Error ? error.message : "The backup couldn't be written." }).catch(() => {});
    throw error;
  }
}

/** When the newest nightly backup was written, if any. */
export async function lastNightlyBackup(): Promise<Date | null> {
  const [latest] = (await listBackups()).filter((backup) => backup.name.startsWith("dossier-backup-nightly-"));
  if (!latest) return null;
  return (await stat(path.join(backupsDir(), latest.name)).catch(() => null))?.mtime ?? null;
}

/**
 * The schedule endpoint's work: the night's backup when it's due (see
 * backupDue), in the Owner's time zone. "off" while nightly backups are off,
 * "not-due" when it isn't night or tonight's is written already.
 */
export async function runDueNightlyBackup(now = new Date()): Promise<"written" | "off" | "not-due"> {
  if (!(await loadSettings()).nightlyBackup) return "off";
  if (!backupDue(now, await lastKnownTimeZone(), await lastNightlyBackup())) return "not-due";
  await runNightlyBackup(now);
  return "written";
}
