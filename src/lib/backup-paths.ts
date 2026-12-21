// Where backups sit in the private Blob store (ADR-0008). Kept apart from
// backups.ts, which is server-only, so the end-to-end tests can name a
// backup's path too.

/** Where backups are kept in the Blob store. */
export const BACKUP_PREFIX = "backups/";

/** A backup's path in the Blob store, from its name. */
export const backupPath = (name: string) => `${BACKUP_PREFIX}${name}`;
