import "server-only";

import { AgentCandidateStatus } from "@/generated/prisma/enums";
import { addDays, dayOf } from "@/lib/calendar-view";
import { zonedTime } from "@/lib/google/slots";
import { findUnfinishedJobs, startJob } from "@/lib/jobs/runner";
import { prisma } from "@/lib/prisma";
import type { AgentRun } from "@/lib/settings";
import { loadSettings } from "@/lib/settings-data";
import { lastKnownTimeZone } from "@/lib/time-zone";

import { AGENT_JOB_KEY, agentScanJob } from "./jobs";
import { agentSlots } from "./run";
import { nextSourceBudgetAt, runLimitProblem } from "./runs";

// The job agent's daily run (E16-4). The schedule endpoint calls it every
// 15 minutes or so (ADR-0003): it starts the day's run once the chosen hour
// has come, in the Owner's time zone, not the server's (usually UTC in Docker).
// Calls after that, today, start nothing.

/** How often the endpoint is called, at most: the next check rounds up to it. */
const EVERY_MS = 15 * 60 * 1000;

/** The moment the run is due on `day`, at `hour` in `timeZone`. */
const dueOn = (day: string, hour: number, timeZone: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return zonedTime(year, month, date, hour, 0, timeZone);
};

/** Whether a run, of either kind, happened on `now`'s day in `timeZone`. */
const ranToday = (runs: readonly AgentRun[], now: Date, timeZone: string) =>
  runs.some((run) => dayOf(new Date(run.at), timeZone) === dayOf(now, timeZone));

/** Whether the day's run should start now: the hour has come, and nothing ran today. */
export function scheduledRunDue(now: Date, hour: number, timeZone: string, runs: readonly AgentRun[]): boolean {
  return now >= dueOn(dayOf(now, timeZone), hour, timeZone) && !ranToday(runs, now, timeZone);
}

/** Today's run (or tomorrow's after any run today), deferred until the whole
 * enabled-search batch fits the rolling budget. The daily hour/timezone is
 * unchanged; a defer is not a second schedule and never runs a subset.
 */
export function nextAgentRun(now: Date, hour: number, timeZone: string, runs: readonly AgentRun[], slots: readonly string[] = []): Date {
  const today = dayOf(now, timeZone);
  if (!ranToday(runs, now, timeZone)) {
    const due = dueOn(today, hour, timeZone);
    // Overdue: the next check starts it.
    const eligible = nextSourceBudgetAt(runs, now, slots);
    // Budget expiry has its own wake-up, not another full 15-minute tick.
    if (eligible > now) return new Date(Math.max(due.getTime(), eligible.getTime()));
    return due > now ? due : new Date(Math.ceil(now.getTime() / EVERY_MS) * EVERY_MS);
  }
  const due = dueOn(addDays(today, 1), hour, timeZone);
  const eligible = nextSourceBudgetAt(runs, due, slots);
  return new Date(Math.max(due.getTime(), eligible.getTime()));
}

/** Starts the day's run when it's due and none is queued or running. */
export async function startDueRun(now = new Date()): Promise<string | null> {
  const settings = await loadSettings();
  if (!settings.agentEnabled) return null;
  // A run begun and not finished takes its next step at once, whatever the hour (#11).
  const open = settings.agentRuns.find((run) => run.message === null && run.plan);
  if (open) return (await findUnfinishedJobs(AGENT_JOB_KEY)).length > 0 ? null : startJob(agentScanJob, { manual: open.manual }, { key: AGENT_JOB_KEY });
  if (!scheduledRunDue(now, settings.agentHour, await lastKnownTimeZone(), settings.agentRuns)) return null;
  const slots = await agentSlots();
  if (slots.length === 0 || runLimitProblem(settings.agentRuns, now, { manual: false, slots })) return null;
  if ((await findUnfinishedJobs(AGENT_JOB_KEY)).length > 0) return null;
  return startJob(agentScanJob, { manual: false }, { key: AGENT_JOB_KEY });
}

/** After a restart, a candidate left DRAFTING has no job to finish it. */
export async function resetInterruptedDrafts(): Promise<number> {
  const { count } = await prisma.agentCandidate.updateMany({
    where: { status: AgentCandidateStatus.DRAFTING },
    data: { status: AgentCandidateStatus.SCORED, error: "Drafting was interrupted. Try again." },
  });
  return count;
}

/**
 * The schedule endpoint's work for the job agent: starts the day's run when
 * it's due, after putting back any candidate a restart left drafting with no
 * job to finish it. Nothing while a run is under way.
 */
export async function runJobAgentCheck(now = new Date()): Promise<string | null> {
  if ((await findUnfinishedJobs(AGENT_JOB_KEY)).length === 0) await resetInterruptedDrafts();
  return startDueRun(now);
}
