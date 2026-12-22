import "server-only";

import { logServerError } from "@/lib/log";

import { blobConfigured, readSavedSetup } from "./saved-setup";
import { hasRequired, rememberSavedSetup } from "./values";

/**
 * Whether this deployment can run:
 * - `ready`: it has everything, from the environment or the saved setup
 * - `needs-setup`: nobody has been through /setup yet
 * - `missing-variables`: something is missing that /setup can't add: there's no Blob
 *   store to keep it in, or the deployment is set up through variables (DOSSIER_PASSWORD)
 * - `storage-error`: the store didn't answer, so it may well be set up. Setup must stay closed.
 */
export type SetupStatus = "ready" | "needs-setup" | "missing-variables" | "storage-error";

let reading: Promise<SetupStatus> | undefined;

/**
 * Where the setup stands. Reads the Blob store only while something is
 * missing, and then every time, since another instance may have finished the
 * setup. It's called by whatever a request reaches first rather than at
 * start-up: Vercel's sign-in for the store comes with a request.
 */
export async function setupStatus(): Promise<SetupStatus> {
  if (hasRequired()) return "ready";
  if (!blobConfigured() || process.env.DOSSIER_PASSWORD?.trim()) return "missing-variables";
  reading ??= read().finally(() => {
    reading = undefined;
  });
  return reading;
}

async function read(): Promise<SetupStatus> {
  try {
    const saved = await readSavedSetup();
    if (!saved) return "needs-setup";
    rememberSavedSetup(saved);
    // A setup without a database relied on DATABASE_URL, which has since been removed.
    return hasRequired() ? "ready" : "storage-error";
  } catch (error) {
    logServerError("reading the saved setup", error);
    return "storage-error";
  }
}

/** Makes the saved setup available to `env`. Await it before the first use of a required variable. */
export async function loadSavedSetup(): Promise<void> {
  await setupStatus();
}
