import "server-only";

import { blobStore } from "@/lib/blob-store";
import { STAGED_IMPORT_PREFIX } from "@/lib/import-staging";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Removes imports staged for upload and never imported (A9), a day after they were staged; returns how many went. */
export async function pruneStagedImports(now: Date): Promise<number> {
  const store = blobStore();
  const stale = (await store.list(STAGED_IMPORT_PREFIX)).filter((file) => now.getTime() - file.uploadedAt.getTime() > DAY_MS);
  for (const file of stale) await store.del(file.pathname);
  return stale.length;
}

/** Removes every import staged for upload, which hold personal data (Delete everything, E10-8). */
export async function deleteAllStagedImports(): Promise<void> {
  await blobStore().deleteAll(STAGED_IMPORT_PREFIX);
}
