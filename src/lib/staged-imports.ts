import "server-only";

import { blobStore } from "@/lib/blob-store";
import { STAGED_IMPORT_PREFIX } from "@/lib/import-staging";

/** Removes every import staged for upload, which hold personal data (Delete everything, E10-8). */
export async function deleteAllStagedImports(): Promise<void> {
  await blobStore().deleteAll(STAGED_IMPORT_PREFIX);
}
