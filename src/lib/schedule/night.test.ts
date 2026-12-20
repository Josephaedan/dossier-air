import { describe, expect, it } from "vitest";

import { dailyDue, hourIn, isNight } from "./night";

const at = (iso: string) => new Date(iso);

describe("hourIn", () => {
  it("is the hour on the clock in the zone, 0 to 23", () => {
    expect(hourIn(at("2026-10-23T12:00:00Z"), "Asia/Tokyo")).toBe(21);
    expect(hourIn(at("2026-10-23T12:00:00Z"), "America/Los_Angeles")).toBe(5);
    expect(hourIn(at("2026-10-23T00:30:00Z"), "UTC")).toBe(0);
  });
});

describe("isNight (ADR-0003)", () => {
  it("is night before 06:00 in the zone, whatever the server's zone is", () => {
    // 02:30 in Amsterdam (CEST, UTC+2), and 06:30 there.
    expect(isNight(at("2026-10-23T00:30:00Z"), "Europe/Amsterdam")).toBe(true);
    expect(isNight(at("2026-10-23T04:30:00Z"), "Europe/Amsterdam")).toBe(false);
    // 02:30 in Los Angeles (PDT, UTC−7), and 19:00 the evening before at 02:00 UTC.
    expect(isNight(at("2026-10-23T09:30:00Z"), "America/Los_Angeles")).toBe(true);
    expect(isNight(at("2026-10-23T02:00:00Z"), "America/Los_Angeles")).toBe(false);
    // The edge of the night in UTC.
    expect(isNight(at("2026-10-23T05:59:00Z"), "UTC")).toBe(true);
    expect(isNight(at("2026-10-23T06:00:00Z"), "UTC")).toBe(false);
  });
});

describe("dailyDue", () => {
  it("is due when it has never run", () => {
    expect(dailyDue(at("2026-10-23T12:00:00Z"), "Europe/Amsterdam", null)).toBe(true);
  });

  it("is due at night when its last run was on an earlier day in the zone", () => {
    // 02:30 on 23 October in Amsterdam; the last run was 21:00 on the 22nd.
    expect(dailyDue(at("2026-10-23T00:30:00Z"), "Europe/Amsterdam", at("2026-10-22T19:00:00Z"))).toBe(true);
    // The same night, a half hour after its run: not again.
    expect(dailyDue(at("2026-10-23T00:30:00Z"), "Europe/Amsterdam", at("2026-10-23T00:00:00Z"))).toBe(false);
  });

  it("is due by the clock once 23 hours have passed since the last run, by day or night", () => {
    expect(dailyDue(at("2026-10-23T12:00:00Z"), "Europe/Amsterdam", at("2026-10-22T13:30:00Z"))).toBe(false);
    expect(dailyDue(at("2026-10-23T12:00:00Z"), "Europe/Amsterdam", at("2026-10-22T12:00:00Z"))).toBe(true);
  });

  it("does its once-a-day work for a call at 02:00 UTC, which is the evening before in Los Angeles", () => {
    const zone = "America/Los_Angeles";
    expect(dailyDue(at("2026-10-23T02:00:00Z"), zone, at("2026-10-22T02:00:00Z"))).toBe(true);
    expect(dailyDue(at("2026-10-23T02:00:00Z"), zone, at("2026-10-23T02:00:00Z"))).toBe(false);
  });
});
