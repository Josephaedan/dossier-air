import "server-only";

import { z } from "zod";

import { JobStatus } from "@/generated/prisma/enums";
import { lockForTransaction } from "@/lib/db-lock";
import { defineJob, scheduleJob } from "@/lib/jobs/runner";
import { prisma } from "@/lib/prisma";
import { loadSettings } from "@/lib/settings-data";

import { publicProfileId } from "./profile";
import { deliverPortfolioWebhooks } from "./webhooks";

/** All "profile changed" webhook jobs share this key so rapid edits fold together. */
export const PORTFOLIO_WEBHOOK_JOB_KEY = "portfolio-webhooks";
/** The step a job names once it starts sending: edits made after that need a follow-up delivery. */
export const SENDING_WEBHOOKS_STEP = "Sending";

/** Makes concurrent callers wait so a burst of edits queues one job. */
const WEBHOOK_QUEUE_LOCK = 621746013;

/**
 * How long a job waits before sending, so a burst of edits made meanwhile
 * folds into one call per webhook URL. Changed by tests.
 */
export const portfolioWebhookTiming = { ms: 5000 };

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

/**
 * Calls every configured Portfolio webhook after a short wait so rapid edits
 * to the Public profile fold into one rebuild trigger per URL (#28).
 */
export const portfolioWebhookJob = defineJob({
  type: "portfolio-webhooks",
  beside: true,
  input: z.object({}),
  result: z.object({ attempted: z.number(), succeeded: z.number(), failed: z.number() }),
  async run(_input, { step, signal }) {
    await wait(portfolioWebhookTiming.ms, signal);
    signal.throwIfAborted();
    if ((await prisma.portfolioWebhook.count()) === 0) {
      return { attempted: 0, succeeded: 0, failed: 0 };
    }
    await step(SENDING_WEBHOOKS_STEP);
    return deliverPortfolioWebhooks();
  },
});

/**
 * Queues a webhook delivery job unless one is already queued or still waiting
 * before `"Sending"`. If a job is currently `"Sending"`, queues one follow-up
 * job so edits made during delivery aren't lost.
 */
export async function queuePortfolioWebhooks(): Promise<void> {
  const where = { key: PORTFOLIO_WEBHOOK_JOB_KEY, type: portfolioWebhookJob.type };
  const queued = await prisma.$transaction(async (tx) => {
    await lockForTransaction(tx, WEBHOOK_QUEUE_LOCK);
    const unfinished = await tx.job.findMany({
      where: { ...where, status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } },
      select: { status: true, step: true },
    });
    if (unfinished.some((job) => job.status === JobStatus.QUEUED || job.step !== SENDING_WEBHOOKS_STEP)) {
      return null;
    }
    const job = await tx.job.create({ data: { ...where, input: {} }, select: { id: true } });
    return job.id;
  });
  if (queued) scheduleJob(queued);
}

/**
 * Called after writes that change Public profile content (#28). Does nothing
 * while the Public resume is off, when no webhooks are configured, or when the
 * write targeted a profile other than the Public profile.
 */
export async function onPublicProfileChanged(profileId?: string): Promise<void> {
  const on = await prisma.setting.findUnique({ where: { key: "publicResume" }, select: { value: true } });
  if (on?.value !== "true") return;
  if ((await prisma.portfolioWebhook.count()) === 0) return;
  if (profileId) {
    const activeId = await publicProfileId(await loadSettings());
    if (activeId !== null && activeId !== profileId) return;
  }
  await queuePortfolioWebhooks();
}
