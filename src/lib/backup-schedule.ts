import "server-only";

import { BACKUP_PREFIX, listBackups, writeBackup } from "@/lib/backups";
import { blobStore } from "@/lib/blob-store";
import { env } from "@/lib/env";
import { logServerError } from "@/lib/log";
import { loadSettings, saveSettings } from "@/lib/settings-data";
import { lastKnownTimeZone } from "@/lib/time-zone";

import { STAGED_IMPORT_PREFIX } from "@/lib/import-staging";
import { dailyDue } from "@/lib/schedule/night";

// Nightly backups (E10-7, SET-10): while "Nightly backups" is on, one export
// is written each night to private Blob storage, and backups older than
// DOSSIER_BACKUP_RETENTION_DAYS are removed. Run from the schedule endpoint (ADR-0003), which may be called
// late, twice or not at all: a backup is written at night in the Owner's time
// zone when there's one to write, or once a day however the calls fall, and
// when it was last written is kept in the database, not the backups folder.

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a nightly backup should be written now (see dailyDue): it's night
 * in `timeZone` and the last one was on an earlier day there, or it's been a
 * day since the last one, or there's none yet.
 */
export function backupDue(now: Date, timeZone: string, lastBackup: Date | null): boolean {
  return dailyDue(now, timeZone, lastBackup);
}

/** Deletes backups older than the retention; returns how many went. */
export async function pruneBackups(now: Date, days = env.DOSSIER_BACKUP_RETENTION_DAYS): Promise<number> {
  const cutoff = now.getTime() - days * DAY_MS;
  const old = (await listBackups()).filter((backup) => backup.modified.getTime() < cutoff);
  for (const backup of old) await blobStore().del(`${BACKUP_PREFIX}${backup.name}`);
  return old.length;
}

/** Removes imports staged for upload and never imported (A9), a day after they were staged. */
export async function pruneStagedImports(now: Date): Promise<number> {
  const store = blobStore();
  const stale = (await store.list(STAGED_IMPORT_PREFIX)).filter((file) => now.getTime() - file.uploadedAt.getTime() > DAY_MS);
  for (const file of stale) await store.del(file.pathname);
  return stale.length;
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
    await pruneStagedImports(now);
    await saveSettings({ backupProblem: null, lastNightlyBackup: now.toISOString() });
    return "written";
  } catch (error) {
    logServerError("nightly backup", error);
    await saveSettings({ backupProblem: error instanceof Error ? error.message : "The backup couldn't be written." }).catch(() => {});
    throw error;
  }
}

/** When the last nightly backup was written, if any: kept in Settings, so it holds wherever the backups folder doesn't. */
export async function lastNightlyBackup(): Promise<Date | null> {
  const { lastNightlyBackup: at } = await loadSettings();
  return at ? new Date(at) : null;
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
