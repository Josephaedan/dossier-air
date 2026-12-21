import "server-only";

import { JobStatus } from "@/generated/prisma/enums";
import { lockForTransaction } from "@/lib/db-lock";
import { startJob } from "@/lib/jobs/runner";
import { prisma } from "@/lib/prisma";

import { LATEST_RESUME_JOB_KEY, RENDERING_STEP, renderLatestResumeJob } from "./render-job";

/** Makes callers queueing a render wait for each other, so a crowd of them queues one job. */
const QUEUE_LOCK = 621746012;
/** After a job, Visitors who find nothing stored don't queue another for this long, whether it worked or not. */
const VISITOR_COOLDOWN_MS = 30_000;

/**
 * Makes sure a render of the Latest resume will happen from the settings and
 * profile as they are now, without waiting for it. One job covers every call
 * made before it starts rendering, so a burst of edits renders once; a call
 * made while a render is under way queues the next one, because that render
 * may have read the data before the edit.
 *
 * Visitors who find nothing stored (`visitor`) ask for a render too, but never
 * more than one at a time, and not again right after a job: a render that keeps
 * failing is not retried at the speed strangers can ask.
 */
export async function queueLatestResume({ visitor = false }: { visitor?: boolean } = {}): Promise<void> {
  const where = { key: LATEST_RESUME_JOB_KEY, type: renderLatestResumeJob.type };
  await prisma.$transaction(async (tx) => {
    await lockForTransaction(tx, QUEUE_LOCK);
    const unfinished = await tx.job.findMany({ where: { ...where, status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } }, select: { status: true, step: true } });
    // One that hasn't started to render will read the data as it is when it does.
    if (unfinished.some((job) => job.status === JobStatus.QUEUED || job.step !== RENDERING_STEP)) return;
    if (visitor) {
      if (unfinished.length > 0) return;
      if ((await tx.job.count({ where: { ...where, createdAt: { gt: new Date(Date.now() - VISITOR_COOLDOWN_MS) } } })) > 0) return;
    }
    // Started while the lock is held, so the next caller sees it.
    await startJob(renderLatestResumeJob, {}, { key: LATEST_RESUME_JOB_KEY });
  });
}

/** Called after every write to what a resume is made from (watch-writes.ts): queues a render while the Public resume is on. */
export async function onProfileWrite(): Promise<void> {
  const on = await prisma.setting.findUnique({ where: { key: "publicResume" }, select: { value: true } });
  if (on?.value === "true") await queueLatestResume();
}
