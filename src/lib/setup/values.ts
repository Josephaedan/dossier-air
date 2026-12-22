import { appUrl } from "./connection";
import type { SavedSetup } from "./saved-setup";

// The saved setup once it's read, for env.ts. On globalThis, because Next.js
// bundles the proxy, pages and route handlers apart, each with its own modules.

const holder = globalThis as unknown as { dossierSavedSetup?: SavedSetup };

/** The variables the app can't run without. */
export const REQUIRED_VARIABLES = ["DOSSIER_PASSWORD", "DOSSIER_SECRET", "DATABASE_URL"] as const;

export function rememberSavedSetup(setup: SavedSetup): void {
  holder.dossierSavedSetup = setup;
}

export function rememberedSetup(): SavedSetup | undefined {
  return holder.dossierSavedSetup;
}

export function forgetSavedSetup(): void {
  delete holder.dossierSavedSetup;
}

const isSet = (value: string | undefined) => Boolean(value?.trim());

/** The environment with the saved setup filled in where a variable isn't set. */
export function withSavedSetup(source: Record<string, string | undefined>, saved = rememberedSetup()): Record<string, string | undefined> {
  if (!saved) return source;
  const filled = { ...source };
  // appUrl(): setups saved before #82 can hold Supabase's session string.
  const values = { DOSSIER_PASSWORD: saved.passwordHash, DOSSIER_SECRET: saved.secret, DATABASE_URL: saved.databaseUrl ? appUrl(saved.databaseUrl) : undefined };
  for (const name of REQUIRED_VARIABLES) if (!isSet(filled[name])) filled[name] = values[name];
  return filled;
}

/** Whether the environment has every required variable, with the saved setup when it's been read. */
export function hasRequired(source: Record<string, string | undefined> = process.env): boolean {
  const values = withSavedSetup(source);
  return REQUIRED_VARIABLES.every((name) => isSet(values[name]));
}
