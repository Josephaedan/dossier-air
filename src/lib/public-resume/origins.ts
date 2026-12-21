/**
 * A site as the CORS list keeps it: scheme, host and port only
 * ("https://me.example"), or null when it isn't a web site's address.
 */
export function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if ((url.protocol !== "https:" && url.protocol !== "http:") || !url.hostname || url.hostname.includes("*")) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** The most sites the Owner can allow. */
export const MAX_PUBLIC_ORIGINS = 20;
