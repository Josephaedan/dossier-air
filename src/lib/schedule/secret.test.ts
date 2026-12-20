import { describe, expect, it } from "vitest";

import { scheduleCallAllowed } from "./secret";

const SECRET = "s".repeat(32);

describe("scheduleCallAllowed (ADR-0003)", () => {
  it("accepts the secret as a bearer token, the way Vercel sends it", () => {
    expect(scheduleCallAllowed(`Bearer ${SECRET}`, SECRET)).toBe(true);
  });

  it("refuses a call without the header", () => {
    expect(scheduleCallAllowed(null, SECRET)).toBe(false);
    expect(scheduleCallAllowed("", SECRET)).toBe(false);
  });

  it("refuses a wrong secret, a wrong length, and a missing Bearer word", () => {
    expect(scheduleCallAllowed(`Bearer ${"x".repeat(32)}`, SECRET)).toBe(false);
    expect(scheduleCallAllowed(`Bearer ${SECRET}x`, SECRET)).toBe(false);
    expect(scheduleCallAllowed(`Bearer ${SECRET.slice(1)}`, SECRET)).toBe(false);
    expect(scheduleCallAllowed(SECRET, SECRET)).toBe(false);
    expect(scheduleCallAllowed(`Basic ${SECRET}`, SECRET)).toBe(false);
  });

  it("refuses every call while no CRON_SECRET is set", () => {
    expect(scheduleCallAllowed("Bearer ", undefined)).toBe(false);
    expect(scheduleCallAllowed(`Bearer ${SECRET}`, undefined)).toBe(false);
    expect(scheduleCallAllowed("Bearer undefined", undefined)).toBe(false);
  });
});
