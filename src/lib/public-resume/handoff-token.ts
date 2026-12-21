import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { deriveKey } from "@/lib/keys";

// On Vercel, the Latest resume's render runs in the one function that ships
// Chromium (#62, ADR-0007). The function that queued the job calls it with a
// token only this deployment can make: an HMAC of the job's id and an expiry,
// keyed by a key derived from DOSSIER_SECRET for this purpose alone, so a print
// token (another key) is not one of these, and the other way round. It travels in a
// request header, never in the URL.

export const RENDER_HANDOFF_HEADER = "x-dossier-render-token";
export const RENDER_HANDOFF_LIFETIME_SECONDS = 60;

const mac = (jobId: string, expires: string, secret?: string) =>
  createHmac("sha256", deriveKey("render-handoff-token", secret)).update(`render-latest-resume\n${jobId}\n${expires}`).digest();

/** A token that lets one call start job `jobId`, for a minute. Looks like `<expiry seconds>.<signature>`. */
export function signRenderHandoffToken(jobId: string, { secret, now = new Date() }: { secret?: string; now?: Date } = {}): string {
  const expires = String(Math.floor(now.getTime() / 1000) + RENDER_HANDOFF_LIFETIME_SECONDS);
  return `${expires}.${mac(jobId, expires, secret).toString("base64url")}`;
}

/** Whether `token` is an unexpired handoff token for exactly `jobId`, signed with this deployment's secret. Compared in constant time. */
export function verifyRenderHandoffToken(
  token: string | null | undefined,
  jobId: string,
  { secret, now = new Date() }: { secret?: string; now?: Date } = {},
): boolean {
  const match = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token ?? "");
  if (!match) return false;
  const [, expires, signature] = match;
  const given = Buffer.from(signature, "base64url");
  const expected = mac(jobId, expires, secret);
  // Both are 32 bytes (a SHA-256 digest), so the comparison never throws on length.
  const valid = given.length === expected.length && timingSafeEqual(given, expected);
  return valid && Number(expires) * 1000 > now.getTime();
}
