import { AsyncLocalStorage } from "node:async_hooks";

// Writes that aren't the Owner's edits to the Public profile (a sync, an import of the
// whole account): the watcher at the database client (public-resume/watch-writes.ts)
// doesn't queue Proposed changes for what's written inside `withoutProposals` (#24).
const suppressed = new AsyncLocalStorage<true>();

/** Runs `work`, whose database writes are never taken as the Owner's edits. */
export function withoutProposals<T>(work: () => Promise<T>): Promise<T> {
  return suppressed.run(true, work);
}

/** Whether the code running now is inside `withoutProposals`. */
export function proposalsSuppressed(): boolean {
  return suppressed.getStore() === true;
}
