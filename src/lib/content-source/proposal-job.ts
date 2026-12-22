import "server-only";

import { z } from "zod";

import { JobStatus } from "@/generated/prisma/enums";
import { lockForTransaction } from "@/lib/db-lock";
import { defineJob, scheduleJob, STALLED_AFTER_MS } from "@/lib/jobs/runner";
import { prisma } from "@/lib/prisma";

import { loadGitHubContentAdapter } from "./load";
import { pushProposals, reconcileProposals } from "./proposals";

/** The jobs that send Proposed changes share this key, so they're found together. */
export const PROPOSAL_JOB_KEY = "content-proposals";
/** The step a job names once it begins to talk to GitHub: an edit made after that needs a job of its own. */
export const SENDING_STEP = "Sending";
/** Makes callers queueing a push wait for each other, so a crowd of them queues one job. */
const PROPOSAL_QUEUE_LOCK = 621746502;

/**
 * How long a job waits before it sends, so a burst of edits made meanwhile is one commit. Changed by tests.
 */
export const proposalTiming = { ms: 1500 };

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

/**
 * Sends the Public profile's Proposed changes to the connected repository in the background (ADR-0006), so
 * an edit never waits for GitHub, and never fails because of it: the job only notes, and a failure stays
 * on the round (`ContentProposal.error`) for the Owner to see. It marks the edits made so far at once, then
 * waits for more of a burst before it sends; the Settings schedule and the next edit send again what failed.
 */
export const pushProposalsJob = defineJob({
  type: "push-proposed-changes",
  // It asks no AI provider, so it doesn't take a slot from the AI jobs.
  beside: true,
  input: z.object({}),
  result: z.object({ status: z.string(), error: z.string().optional() }),
  async run(_input, { step, signal }) {
    await reconcileProposals();
    await wait(proposalTiming.ms, signal);
    signal.throwIfAborted();
    const loaded = await loadGitHubContentAdapter();
    if (!loaded.ok) return { status: "off" };
    await step(SENDING_STEP);
    const outcome = await pushProposals(loaded.adapter);
    return outcome.status === "failed" ? { status: outcome.status, error: outcome.error } : { status: outcome.status };
  },
});

/**
 * Makes sure Proposed changes will be sent, from the edits as they are when the job gets to send, without
 * waiting for it. One job covers every call made before it starts sending; a call made while one is sending
 * queues the next, which finds the push busy and asks it to go round again.
 */
export async function queueProposalPush(): Promise<void> {
  const where = { key: PROPOSAL_JOB_KEY, type: pushProposalsJob.type };
  const queued = await prisma.$transaction(async (tx) => {
    await lockForTransaction(tx, PROPOSAL_QUEUE_LOCK);
    // A job that has made no progress for as long as the runner waits before it calls one stopped is one whose function died.
    const alive = new Date(Date.now() - STALLED_AFTER_MS);
    const unfinished = await tx.job.findMany({
      where: { ...where, status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] }, updatedAt: { gte: alive } },
      select: { status: true, step: true },
    });
    if (unfinished.some((job) => job.status === JobStatus.QUEUED || job.step !== SENDING_STEP)) return null;
    return (await tx.job.create({ data: { ...where, input: {} }, select: { id: true } })).id;
  });
  if (queued) scheduleJob(queued);
}
