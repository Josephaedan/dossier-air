import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));

import { createTestClient, resetDatabase } from "@/test/db";

import { consumeTailorRateLimit, DAY_MS, hashVisitorIp, HOUR_MS } from "./rate-limit";

const db = createTestClient();
const START = new Date("2026-12-21T10:00:00Z");
const at = (ms: number) => new Date(START.getTime() + ms);

beforeEach(() => resetDatabase(db));
afterAll(() => db.$disconnect());

describe("consumeTailorRateLimit", () => {
  it("allows only 3 requests during a concurrent burst of 6 from the same address", async () => {
    const burst = await Promise.all(
      Array.from({ length: 6 }, () => consumeTailorRateLimit(db, "203.0.113.10", START)),
    );
    expect(burst.filter((result) => result.allowed)).toHaveLength(3);
    expect(burst.filter((result) => !result.allowed)).toHaveLength(3);

    const rows = await db.visitorRateLimit.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].ipHash).toBe(hashVisitorIp("203.0.113.10"));
    expect(rows[0].ipHash).not.toContain("203.0.113.10");
    expect(rows[0].hits).toHaveLength(3);
  });

  it("enforces the 10-per-day cap across hours without blocking other addresses", async () => {
    for (let i = 0; i < 10; i++) {
      expect(await consumeTailorRateLimit(db, "203.0.113.20", at(i * 2 * HOUR_MS))).toEqual({ allowed: true });
    }

    const eleventh = await consumeTailorRateLimit(db, "203.0.113.20", at(19 * HOUR_MS));
    expect(eleventh).toEqual({
      allowed: false,
      window: "day",
      retryAfterSeconds: 5 * 3600,
    });

    // A different address has its own independent counter.
    expect(await consumeTailorRateLimit(db, "198.51.100.5", at(19 * HOUR_MS))).toEqual({ allowed: true });
    // After 24 hours the oldest hit drops off and the first address can tailor again.
    expect(await consumeTailorRateLimit(db, "203.0.113.20", at(DAY_MS))).toEqual({ allowed: true });
  });

  it("prunes rows untouched for more than 24 hours on write", async () => {
    expect(await consumeTailorRateLimit(db, "203.0.113.30", START)).toEqual({ allowed: true });
    expect(await consumeTailorRateLimit(db, "198.51.100.40", at(DAY_MS + 1))).toEqual({ allowed: true });

    const rows = await db.visitorRateLimit.findMany({ select: { ipHash: true } });
    expect(rows).toEqual([{ ipHash: hashVisitorIp("198.51.100.40") }]);
  });

  it("does not store raw IP addresses anywhere in VisitorRateLimit", async () => {
    const ip = "192.0.2.99";
    await consumeTailorRateLimit(db, ip, START);
    const rows = await db.visitorRateLimit.findMany();
    expect(JSON.stringify(rows)).not.toContain(ip);
    expect(rows[0].ipHash).toBe(hashVisitorIp(ip));
  });
});
