/** Night is before this hour, in the Owner's time zone (ADR-0003). */
const NIGHT_ENDS_AT_HOUR = 6;

/** The hour in `timeZone`, 0 to 23. */
const hourIn = (moment: Date, timeZone: string) => Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(moment));

/**
 * Whether it's night in `timeZone`: daily work (the nightly backup, Startups'
 * refresh) runs only then, so it never happens in the Owner's working day,
 * whatever zone the server is in.
 */
export function isNight(now: Date, timeZone: string): boolean {
  return hourIn(now, timeZone) < NIGHT_ENDS_AT_HOUR;
}
