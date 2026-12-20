import { dayOf } from "@/lib/calendar-view";

/** Night is before this hour, in the Owner's time zone (ADR-0003). */
const NIGHT_ENDS_AT_HOUR = 6;

/**
 * A daily job is due again once this long has passed since its last run, so
 * a call made once a day, at the same clock time, still does its work: a
 * little under 24 hours, so a call that's a few minutes earlier counts.
 */
const DAILY_GAP_MS = 23 * 60 * 60 * 1000;

/** The hour in `timeZone`, 0 to 23. */
export function hourIn(moment: Date, timeZone: string): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(moment));
}

/**
 * Whether it's night in `timeZone`: daily work (the nightly backup, Startups'
 * refresh) prefers then, so it never happens in the Owner's working day,
 * whatever zone the server is in.
 */
export function isNight(now: Date, timeZone: string): boolean {
  return hourIn(now, timeZone) < NIGHT_ENDS_AT_HOUR;
}

/**
 * Whether a daily job is due now (ADR-0003): it has never run; or it's night
 * in `timeZone` and its last run was on an earlier day there; or its last run
 * is more than 23 hours old. Night is preferred when the endpoint is called
 * often, and a once-a-day call always does the work.
 */
export function dailyDue(now: Date, timeZone: string, last: Date | null): boolean {
  if (!last) return true;
  if (now.getTime() - last.getTime() > DAILY_GAP_MS) return true;
  return isNight(now, timeZone) && dayOf(last, timeZone) !== dayOf(now, timeZone);
}
