import "server-only";

import { findUnfinishedJobs } from "@/lib/jobs/runner";
import type { SettingsData } from "@/lib/settings";
import { loadSettings } from "@/lib/settings-data";
import { lastKnownTimeZone } from "@/lib/time-zone";

import { dailyDue } from "@/lib/schedule/night";
import { startStartupsRefresh, STARTUPS_JOB_KEY } from "./refresh";

// Startups' daily refresh (#222), run by the schedule endpoint (ADR-0003).
// Nothing is fetched until the user presses Refresh once, and the daily
// refresh stops when the screen hasn't been opened for two weeks, so an
// install nobody uses Startups on asks no one anything.

const DAY_MS = 24 * 60 * 60 * 1000;
/** Refreshes keep going while the screen was opened within this long. */
const IN_USE_MS = 14 * DAY_MS;

/**
 * Whether the daily refresh is due: it ran before (by hand, so there's a
 * last one), the screen is in use, and the daily refresh is due (see
 * dailyDue: at night in the Owner's zone, or a day since the last one).
 */
export function startupsRefreshDue(settings: Pick<SettingsData, "startupsViewedAt" | "startupsLastRefresh">, now: Date, timeZone: string): boolean {
  const { startupsViewedAt: viewed, startupsLastRefresh: last } = settings;
  if (!viewed || !last) return false;
  if (now.getTime() - Date.parse(viewed) >= IN_USE_MS) return false;
  return dailyDue(now, timeZone, new Date(last.at));
}

/** The schedule endpoint's work: starts the day's refresh when it's due, and none is under way. */
export async function startDueStartupsRefresh(now = new Date()): Promise<string | null> {
  const timeZone = await lastKnownTimeZone();
  if (!startupsRefreshDue(await loadSettings(), now, timeZone)) return null;
  if ((await findUnfinishedJobs(STARTUPS_JOB_KEY)).length > 0) return null;
  return startStartupsRefresh();
}
