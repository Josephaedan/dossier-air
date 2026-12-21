import "server-only";

import { blobStore } from "@/lib/blob-store";
import { buildExport } from "@/lib/data-export";
import { importExport, parseExport } from "@/lib/data-import";
import { prisma } from "@/lib/prisma";

// Backups (E10-6, E10-7, ADR-0008): exports written to the private Blob store
// under backups/. They never hold the API key in plain text.

export type BackupReason = "before-import" | "nightly";

/** Where backups are kept in the Blob store. */
export const BACKUP_PREFIX = "backups/";
const BACKUP_NAME = /^dossier-backup-[\w-]+\.json$/;

/** A backup's path in the Blob store, from its name. */
export const backupPath = (name: string) => `${BACKUP_PREFIX}${name}`;
/** A backup's name, from its path in the Blob store. */
const backupName = (pathname: string) => pathname.slice(BACKUP_PREFIX.length);

const pad = (value: number) => String(value).padStart(2, "0");

/** "dossier-backup-nightly-2026-09-28-030000.json", in the server's time zone. */
function backupFileName(reason: BackupReason, now: Date): string {
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `dossier-backup-${reason}-${day}-${time}.json`;
}

/** Writes an export of everything to the Blob store; returns the backup's name. */
export async function writeBackup(reason: BackupReason, now = new Date()): Promise<string> {
  const data = await buildExport(prisma, { now });
  const name = backupFileName(reason, now);
  await blobStore().put(backupPath(name), JSON.stringify(data, null, 2), { contentType: "application/json" });
  return name;
}

/** The backups, newest first. */
export async function listBackups(): Promise<{ name: string; modified: Date }[]> {
  const files = await blobStore().list(BACKUP_PREFIX);
  return files
    .map(({ pathname, uploadedAt }) => ({ name: backupName(pathname), modified: uploadedAt }))
    .filter(({ name }) => BACKUP_NAME.test(name))
    .sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

/** A backup's JSON, or null when there's no backup by that name. */
/** Whether a name is one a backup this server wrote has. */
export const isBackupName = (name: string) => BACKUP_NAME.test(name);

export async function readBackup(name: string): Promise<string | null> {
  if (!isBackupName(name)) throw new Error(`${name} isn't a backup this server wrote.`);
  const bytes = await blobStore().get(backupPath(name));
  return bytes ? new TextDecoder().decode(bytes) : null;
}

/**
 * Restores a backup in place of the current data (as an import does), backing
 * up what it replaces first. Returns the name of that backup.
 */
export async function restoreBackup(name: string): Promise<{ backup: string }> {
  const text = await readBackup(name);
  if (text === null) throw new Error(`There's no backup called ${name}.`);
  const parsed = parseExport(text);
  if (!parsed.ok) throw new Error(parsed.error);
  const backup = await writeBackup("before-import");
  await importExport(prisma, parsed.data);
  return { backup };
}

/** Deletes every backup (Delete everything, E10-8). */
export async function deleteAllBackups(): Promise<void> {
  await blobStore().deleteAll(BACKUP_PREFIX);
}
