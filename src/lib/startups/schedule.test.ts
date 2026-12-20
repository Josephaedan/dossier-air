import { afterEach, describe, expect, it, vi } from "vitest";

import { startDueStartupsRefresh, startupsRefreshDue } from "./schedule";

const state = vi.hoisted(() => ({
  settings: { startupsViewedAt: null as string | null, startupsLastRefresh: null as { at: string } | null },
  unfinished: [] as { id: string }[],
  zone: "Europe/Amsterdam",
}));
vi.mock("@/lib/settings-data", () => ({ loadSettings: async () => state.settings }));
vi.mock("@/lib/jobs/runner", () => ({ findUnfinishedJobs: async () => state.unfinished }));
vi.mock("@/lib/log", () => ({ logServerError: vi.fn() }));
vi.mock("@/lib/time-zone", () => ({ lastKnownTimeZone: async () => state.zone }));
const start = vi.hoisted(() => vi.fn(async () => "job-1"));
vi.mock("./refresh", () => ({ STARTUPS_JOB_KEY: "startups-refresh", startStartupsRefresh: start }));

afterEach(() => {
  start.mockClear();
  state.unfinished = [];
  state.zone = "Europe/Amsterdam";
});

// 14:00 in Amsterdam (CEST, UTC+2): not night there.
const now = new Date("2026-10-23T12:00:00Z");
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
const refresh = (at: string) => ({ at, added: 0, sources: [], emailsFound: 0 });
const amsterdam = "Europe/Amsterdam";

describe("Startups' daily refresh (#222)", () => {
  it("waits for the first refresh by hand, and runs daily while the screen is in use", () => {
    expect(startupsRefreshDue({ startupsViewedAt: hoursAgo(1), startupsLastRefresh: null }, now, amsterdam)).toBe(false);
    expect(startupsRefreshDue({ startupsViewedAt: null, startupsLastRefresh: refresh(hoursAgo(30)) }, now, amsterdam)).toBe(false);
    // Less than 23 hours since the last one, and it's not night: not yet.
    expect(startupsRefreshDue({ startupsViewedAt: hoursAgo(1), startupsLastRefresh: refresh(hoursAgo(22)) }, now, amsterdam)).toBe(false);
    // A day since the last one: due, even in the afternoon, so a once-a-day call does the work.
    expect(startupsRefreshDue({ startupsViewedAt: hoursAgo(1), startupsLastRefresh: refresh(hoursAgo(24)) }, now, amsterdam)).toBe(true);
    expect(startupsRefreshDue({ startupsViewedAt: hoursAgo(15 * 24), startupsLastRefresh: refresh(hoursAgo(30)) }, now, amsterdam)).toBe(false);
  });

  it("starts the refresh when due at night in the Owner's time zone, unless one is under way", async () => {
    // 02:00 in Amsterdam (CEST, UTC+2): night there.
    const night = new Date("2026-10-23T00:00:00Z");
    state.settings = { startupsViewedAt: hoursAgo(1), startupsLastRefresh: refresh(new Date(night.getTime() - 23 * 3_600_000).toISOString()) };
    expect(await startDueStartupsRefresh(night)).toBe("job-1");
    state.unfinished = [{ id: "running" }];
    expect(await startDueStartupsRefresh(night)).toBeNull();
    state.settings = { startupsViewedAt: null, startupsLastRefresh: null };
    expect(await startDueStartupsRefresh(night)).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("waits for the night when the last refresh is less than a day old", async () => {
    // 14:00 in Amsterdam: the last refresh is two hours old, so nothing is due.
    state.settings = { startupsViewedAt: hoursAgo(1), startupsLastRefresh: refresh(hoursAgo(2)) };
    expect(await startDueStartupsRefresh(now)).toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it("does the day's refresh from a once-a-day call at 02:00 UTC, which is the evening before in Los Angeles", async () => {
    state.zone = "America/Los_Angeles";
    const call = new Date("2026-10-23T02:00:00Z");
    state.settings = { startupsViewedAt: "2026-10-22T01:00:00Z", startupsLastRefresh: refresh("2026-10-22T02:00:00Z") };
    expect(await startDueStartupsRefresh(call)).toBe("job-1");
    // The refresh records itself; the next call finds it done.
    state.settings = { startupsViewedAt: "2026-10-22T01:00:00Z", startupsLastRefresh: refresh(call.toISOString()) };
    expect(await startDueStartupsRefresh(call)).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);
  });
});
