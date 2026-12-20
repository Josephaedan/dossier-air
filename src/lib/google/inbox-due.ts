const MINUTE_MS = 60_000;

/**
 * Whether the inbox check is due: it has never run, or the Gmail interval in
 * Settings has passed since the last one. The schedule endpoint may be called
 * more often than that; the check then waits for its turn.
 */
export function inboxCheckDue(lastSyncAt: Date | null, intervalMinutes: number, now: Date): boolean {
  return !lastSyncAt || now.getTime() - lastSyncAt.getTime() >= intervalMinutes * MINUTE_MS;
}
