import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Whether a schedule call carries the CRON_SECRET (ADR-0003): as
 * `Authorization: Bearer <secret>`, which is how Vercel sends it for its
 * daily schedules and how the GitHub Actions workflow sends it. Compared in
 * constant time, on digests so the length of the secret doesn't show either.
 * No secret configured refuses every call.
 */
export function scheduleCallAllowed(authorization: string | null, secret: string | undefined): boolean {
  if (!secret || !authorization?.startsWith("Bearer ")) return false;
  const digest = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(digest(authorization.slice("Bearer ".length)), digest(secret));
}
