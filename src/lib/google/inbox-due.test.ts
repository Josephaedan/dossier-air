import { describe, expect, it } from "vitest";

import { inboxCheckDue } from "./inbox-due";

const now = new Date("2026-10-20T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

describe("inboxCheckDue (ADR-0003)", () => {
  it("is due when it has never run", () => {
    expect(inboxCheckDue(null, 10, now)).toBe(true);
  });

  it("is due once the Gmail interval in Settings has passed since the last check", () => {
    expect(inboxCheckDue(minutesAgo(9), 10, now)).toBe(false);
    expect(inboxCheckDue(minutesAgo(10), 10, now)).toBe(true);
    expect(inboxCheckDue(minutesAgo(45), 30, now)).toBe(true);
    expect(inboxCheckDue(minutesAgo(25), 30, now)).toBe(false);
  });
});
