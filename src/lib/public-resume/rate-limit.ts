import "server-only";

import { createHmac } from "node:crypto";

import type { PrismaClient } from "@/generated/prisma/client";
import { deriveKey } from "@/lib/keys";

// Short-lived hashed per-address rate limits for Visitor tailoring (#17,
// ADR-0010): 3 Tailored resumes per hour and 10 per day. Addresses are only
// ever kept as an HMAC-SHA256 digest and rows untouched for 24 hours are
// pruned on write.

export const TAILOR_LIMIT_HOUR = 3;
export const TAILOR_LIMIT_DAY = 10;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

export type RateLimitDecision =
  | { allowed: true; nextHits: number[] }
  | { allowed: false; retryAfterSeconds: number; window: "hour" | "day" };

export type TailorRateLimitResult =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number; window: "hour" | "day" };

/** HMAC-SHA256 digest of a Visitor's address, keyed separately from other secrets. */
export function hashVisitorIp(ip: string): string {
  const normalized = ip.trim().toLowerCase();
  return createHmac("sha256", deriveKey("visitor-rate-limit")).update(normalized).digest("hex");
}

/**
 * Evaluates the sliding 1-hour (3) and 24-hour (10) limits against existing
 * hit timestamps. Prunes entries older than 24 hours.
 */
export function evaluateRateLimit(hits: number[], nowMs: number): RateLimitDecision {
  const active = hits
    .filter((ts) => typeof ts === "number" && Number.isFinite(ts) && ts > nowMs - DAY_MS)
    .sort((a, b) => a - b);

  const recentHour = active.filter((ts) => ts > nowMs - HOUR_MS);

  const hourWaitMs =
    recentHour.length >= TAILOR_LIMIT_HOUR
      ? recentHour[recentHour.length - TAILOR_LIMIT_HOUR] + HOUR_MS - nowMs
      : 0;
  const dayWaitMs =
    active.length >= TAILOR_LIMIT_DAY
      ? active[active.length - TAILOR_LIMIT_DAY] + DAY_MS - nowMs
      : 0;

  if (dayWaitMs > 0 && dayWaitMs >= hourWaitMs) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(dayWaitMs / 1000)),
      window: "day",
    };
  }
  if (hourWaitMs > 0) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(hourWaitMs / 1000)),
      window: "hour",
    };
  }
  return { allowed: true, nextHits: [...active, nowMs] };
}

/** Human-facing retry message for HTTP 429 responses. */
export function formatRetryMessage(retryAfterSeconds: number): string {
  const totalMinutes = Math.max(1, Math.ceil(Math.max(1, retryAfterSeconds) / 60));
  if (totalMinutes < 60) {
    return `You've reached the limit for tailored resumes. Try again in ${totalMinutes} ${totalMinutes === 1 ? "minute" : "minutes"}.`;
  }
  const hours = Math.ceil(totalMinutes / 60);
  return `You've reached the limit for tailored resumes. Try again in ${hours} ${hours === 1 ? "hour" : "hours"}.`;
}

/**
 * Checks and records one tailoring request for `ip` inside a transaction with
 * a row lock so concurrent bursts cannot slip past the limit.
 */
export async function consumeTailorRateLimit(
  db: PrismaClient,
  ip: string,
  now = new Date(),
): Promise<TailorRateLimitResult> {
  const ipHash = hashVisitorIp(ip);
  const nowMs = now.getTime();
  return db.$transaction(async (tx) => {
    // Upsert with a no-op update locks the row across concurrent transactions.
    await tx.$executeRaw`
      INSERT INTO "VisitorRateLimit" ("ipHash", "hits", "updatedAt")
      VALUES (${ipHash}, '[]'::jsonb, ${now})
      ON CONFLICT ("ipHash") DO UPDATE SET "ipHash" = excluded."ipHash"`;
    const row = await tx.visitorRateLimit.findUniqueOrThrow({
      where: { ipHash },
      select: { hits: true },
    });
    const hits = Array.isArray(row.hits)
      ? row.hits.filter((value): value is number => typeof value === "number" && Number.isFinite(value))
      : [];
    const decision = evaluateRateLimit(hits, nowMs);
    if (!decision.allowed) {
      return {
        allowed: false as const,
        retryAfterSeconds: decision.retryAfterSeconds,
        window: decision.window,
      };
    }
    await tx.visitorRateLimit.update({
      where: { ipHash },
      data: { hits: decision.nextHits, updatedAt: now },
    });
    await tx.visitorRateLimit.deleteMany({
      where: { updatedAt: { lt: new Date(nowMs - DAY_MS) } },
    });
    return { allowed: true as const };
  });
}
