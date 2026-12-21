import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));

import {
  DAY_MS,
  evaluateRateLimit,
  formatRetryMessage,
  hashVisitorIp,
  HOUR_MS,
  TAILOR_LIMIT_DAY,
  TAILOR_LIMIT_HOUR,
} from "./rate-limit";

const START = Date.parse("2026-12-21T10:00:00Z");

describe("hashVisitorIp", () => {
  it("produces a deterministic HMAC digest that does not contain the raw address", () => {
    const ip = "203.0.113.42";
    const first = hashVisitorIp(ip);
    const second = hashVisitorIp(ip);
    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toContain(ip);
    expect(hashVisitorIp("198.51.100.7")).not.toBe(first);
  });

  it("normalizes surrounding whitespace and IPv6 casing before hashing", () => {
    expect(hashVisitorIp("  2001:DB8::1  ")).toBe(hashVisitorIp("2001:db8::1"));
  });
});

describe("evaluateRateLimit", () => {
  it("allows up to 3 requests within an hour and rejects the 4th with exact Retry-After", () => {
    expect(TAILOR_LIMIT_HOUR).toBe(3);
    expect(TAILOR_LIMIT_DAY).toBe(10);

    let hits: number[] = [];
    for (let i = 0; i < 3; i++) {
      const decision = evaluateRateLimit(hits, START + i * 60_000);
      expect(decision.allowed).toBe(true);
      if (!decision.allowed) throw new Error("expected allowed");
      hits = decision.nextHits;
    }

    const refused = evaluateRateLimit(hits, START + 10 * 60_000);
    expect(refused).toEqual({
      allowed: false,
      window: "hour",
      retryAfterSeconds: 50 * 60,
    });
  });

  it("allows again once the oldest hit leaves the 1-hour window", () => {
    const hits = [START, START + 60_000, START + 120_000];
    expect(evaluateRateLimit(hits, START + HOUR_MS - 1).allowed).toBe(false);
    expect(evaluateRateLimit(hits, START + HOUR_MS)).toEqual({
      allowed: true,
      nextHits: [START, START + 60_000, START + 120_000, START + HOUR_MS],
    });
  });

  it("enforces the 10-per-day cap across hours and reports the day retry window", () => {
    const hits = [
      START,
      START + 2 * HOUR_MS,
      START + 4 * HOUR_MS,
      START + 6 * HOUR_MS,
      START + 8 * HOUR_MS,
      START + 10 * HOUR_MS,
      START + 12 * HOUR_MS,
      START + 14 * HOUR_MS,
      START + 16 * HOUR_MS,
      START + 18 * HOUR_MS,
    ];
    const refused = evaluateRateLimit(hits, START + 19 * HOUR_MS);
    expect(refused).toEqual({
      allowed: false,
      window: "day",
      retryAfterSeconds: 5 * 3600,
    });

    const afterDay = evaluateRateLimit(hits, START + DAY_MS);
    expect(afterDay.allowed).toBe(true);
    if (!afterDay.allowed) throw new Error("expected allowed");
    expect(afterDay.nextHits).toHaveLength(10);
    expect(afterDay.nextHits[0]).toBe(START + 2 * HOUR_MS);
  });

  it("uses the longer day wait when both the hour and day limits are hit", () => {
    const hits = [
      START,
      START + 2 * HOUR_MS,
      START + 4 * HOUR_MS,
      START + 6 * HOUR_MS,
      START + 8 * HOUR_MS,
      START + 10 * HOUR_MS,
      START + 12 * HOUR_MS,
      START + 14 * HOUR_MS,
      START + 14 * HOUR_MS + 60_000,
      START + 14 * HOUR_MS + 120_000,
    ];
    const refused = evaluateRateLimit(hits, START + 14 * HOUR_MS + 180_000);
    expect(refused.allowed).toBe(false);
    if (refused.allowed) throw new Error("expected refused");
    expect(refused.window).toBe("day");
    expect(refused.retryAfterSeconds).toBe(10 * 3600 - 180);
  });

  it("prunes hits older than 24 hours", () => {
    const result = evaluateRateLimit([START - DAY_MS, START - DAY_MS - 1000, START - 1000], START);
    expect(result).toEqual({
      allowed: true,
      nextHits: [START - 1000, START],
    });
  });

  it("rounds Retry-After up to at least 1 second", () => {
    const hits = [START, START + 1000, START + 2000];
    expect(evaluateRateLimit(hits, START + HOUR_MS - 1)).toEqual({
      allowed: false,
      window: "hour",
      retryAfterSeconds: 1,
    });
  });
});

describe("formatRetryMessage", () => {
  it("formats singular and plural minutes and hours with a clear retry message", () => {
    expect(formatRetryMessage(1)).toBe("You've reached the limit for tailored resumes. Try again in 1 minute.");
    expect(formatRetryMessage(60)).toBe("You've reached the limit for tailored resumes. Try again in 1 minute.");
    expect(formatRetryMessage(720)).toBe("You've reached the limit for tailored resumes. Try again in 12 minutes.");
    expect(formatRetryMessage(3599)).toBe("You've reached the limit for tailored resumes. Try again in 1 hour.");
    expect(formatRetryMessage(3600)).toBe("You've reached the limit for tailored resumes. Try again in 1 hour.");
    expect(formatRetryMessage(7200)).toBe("You've reached the limit for tailored resumes. Try again in 2 hours.");
    expect(formatRetryMessage(18_000)).toBe("You've reached the limit for tailored resumes. Try again in 5 hours.");
  });
});
