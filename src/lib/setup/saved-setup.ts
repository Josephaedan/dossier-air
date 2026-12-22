import { BlobNotFoundError, get, head, put } from "@vercel/blob";
import { z } from "zod";

// What onboarding (/setup) decides, for a deployment that was made without
// DATABASE_URL, DOSSIER_SECRET and DOSSIER_PASSWORD: a running deployment can't
// set its own environment variables, so they're kept in one file in the private
// Blob store. Environment variables win over it. No "server-only":
// scripts/vercel-build.ts reads it too, to migrate the database on later deploys.

/** Not under any prefix the app lists, clears or serves. */
export const SAVED_SETUP_PATH = "setup/setup.json";

const savedSetupSchema = z.object({
  version: z.literal(1),
  /** The sign-in password's argon2id hash, as DOSSIER_PASSWORD would hold it. */
  passwordHash: z.string().min(1),
  /** Generated once, as DOSSIER_SECRET would hold it. */
  secret: z.string().min(32),
  /** Null when DATABASE_URL was already set by the deployment. */
  databaseUrl: z.string().nullable(),
  /** The same database without a transaction pooler, for migrations. */
  directUrl: z.string().nullable(),
});

export type SavedSetup = z.infer<typeof savedSetupSchema>;

/** Whether the deployment has a Blob store: its token, or its id for Vercel's own sign-in (OIDC). */
export function blobConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.BLOB_READ_WRITE_TOKEN || env.BLOB_STORE_ID);
}

/** The saved setup, or null when there is none. Throws when the store can't be read, which must never look like "none". */
export async function readSavedSetup(): Promise<SavedSetup | null> {
  let url: string;
  try {
    url = (await head(SAVED_SETUP_PATH)).url;
  } catch (error) {
    if (error instanceof BlobNotFoundError) return null;
    throw error;
  }
  const result = await get(url, { access: "private", useCache: false });
  if (!result || result.statusCode !== 200) throw new Error("The saved setup exists but couldn't be read.");
  let content: unknown;
  try {
    content = await new Response(result.stream).json();
  } catch {
    throw new Error("The saved setup isn't valid JSON.");
  }
  const parsed = savedSetupSchema.safeParse(content);
  // Without zod's message, which could quote the file.
  if (!parsed.success) throw new Error("The saved setup has an unexpected shape.");
  return parsed.data;
}

/** Saves the setup, once: false when there already is one, which stays as it is. */
export async function createSavedSetup(setup: SavedSetup): Promise<boolean> {
  try {
    await put(SAVED_SETUP_PATH, JSON.stringify(setup), {
      access: "private",
      contentType: "application/json",
      addRandomSuffix: false,
      allowOverwrite: false,
    });
    return true;
  } catch (error) {
    // The store refuses to overwrite with a general error, so look what's there.
    if (await readSavedSetup()) return false;
    throw error;
  }
}
