import "server-only";

import type { z } from "zod";

import { after } from "next/server";

import { Prisma } from "@/generated/prisma/client";
import { JobStatus } from "@/generated/prisma/enums";
import { loadAiConfig } from "@/lib/ai/config";
import { AiError } from "@/lib/ai/errors";
import { providerOption } from "@/lib/ai/provider-options";
import { logServerError, logServerWarning } from "@/lib/log";
import { lockForTransaction } from "@/lib/db-lock";
import { prisma } from "@/lib/prisma";
import { withoutNul } from "@/lib/without-nul";

// Long AI tasks run as background jobs (E6-7). A job's state is only its Job
// row (ADR-0006): the request that starts one returns at once with its id,
// the work runs after that response (`after`) and writes its named steps and
// result to the row. Nothing about a job is kept between requests, so any
// instance can read, follow or cancel it from the row, and a job waits for a
// free slot by looking at the rows of the jobs running now.

export type JobContext = {
  /** The job's own id, e.g. to link it to the application it makes. */
  id: string;
  /** Names the step now in progress, e.g. "Reading the posting". */
  step: (name: string) => Promise<void>;
  /** Aborts when the job is cancelled; pass it on to AI calls. */
  signal: AbortSignal;
};

export type JobDefinition<I, R> = {
  type: string;
  input: z.ZodType<I>;
  result: z.ZodType<R>;
  /**
   * Does the work. It may run again on Retry with the same input, so it must
   * write its data idempotently (upsert, or replace in one transaction).
   */
  run: (input: I, context: JobContext) => Promise<R>;
  /**
   * Runs beside the other jobs, outside their limit, because it asks no AI
   * provider: a search across portals (E22-4) shouldn't wait for a letter.
   */
  beside?: boolean;
};

/** What a page learns about a job. */
export type JobView<R = unknown> = {
  id: string;
  type: string;
  status: JobStatus;
  step: string | null;
  error: string | null;
  result: R | null;
};

const JOB_MESSAGES = {
  failed: "Something went wrong while working on this. Try again.",
  interrupted: "Dossier restarted before this finished. Try again.",
  cancelled: "Cancelled.",
} as const;

/** Jobs at once: local models do best with one request at a time (PRD §11). */
const LOCAL_CONCURRENCY = 1;
const HOSTED_CONCURRENCY = 3;
/** How often a job waiting for a free slot looks again, and a follower reads the row. */
const WAIT_MS = 200;
const FOLLOW_MS = 500;

type Listener = (job: JobView) => void;

type RunnerState = {
  definitions: Map<string, JobDefinition<unknown, unknown>>;
};

// On globalThis, so the dev server's hot reloads keep the registry of job types.
const globalForJobs = globalThis as unknown as { jobRunner?: RunnerState };
const state: RunnerState = (globalForJobs.jobRunner ??= { definitions: new Map() });

/**
 * Aborts the AI calls of the jobs running in this instance right now. Only
 * while a job runs; a job cancelled elsewhere stops at its next step instead.
 */
const controllers = new Map<string, AbortController>();

/** Registers a job type; call at module level where the job is defined. */
export function defineJob<I, R>(definition: JobDefinition<I, R>): JobDefinition<I, R> {
  state.definitions.set(definition.type, definition as JobDefinition<unknown, unknown>);
  return definition;
}

const VIEW_FIELDS = { id: true, type: true, status: true, step: true, error: true, result: true } as const;

export async function getJob(id: string): Promise<JobView | null> {
  return prisma.job.findUnique({ where: { id }, select: VIEW_FIELDS });
}

/** The newest job for something on screen, e.g. "application:<id>", to reattach after a reload. */
export async function findLatestJob(key: string): Promise<JobView | null> {
  return prisma.job.findFirst({ where: { key }, orderBy: { createdAt: "desc" }, select: VIEW_FIELDS });
}

/** Jobs for something on screen that are still queued or running, oldest first, with their input. */
export async function findUnfinishedJobs(key: string): Promise<{ id: string; type: string; input: unknown }[]> {
  return prisma.job.findMany({
    where: { key, status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } },
    orderBy: { createdAt: "asc" },
    select: { id: true, type: true, input: true },
  });
}

export function isFinished(job: Pick<JobView, "status">): boolean {
  return job.status === JobStatus.DONE || job.status === JobStatus.FAILED;
}

/**
 * Starts a job and returns its id right away. A job that works on an
 * application names it, so deleting the application deletes the job too.
 */
export async function startJob<I, R>(
  definition: JobDefinition<I, R>,
  input: NoInfer<I>,
  options: { key?: string; applicationId?: string } = {},
): Promise<string> {
  defineJob(definition);
  const job = await prisma.job.create({
    data: {
      type: definition.type,
      key: options.key,
      applicationId: options.applicationId,
      input: definition.input.parse(input) as Prisma.InputJsonValue,
    },
    select: { id: true },
  });
  schedule(job.id);
  return job.id;
}

/** Runs the job after the response that started it, here; its row says whether it's still wanted. */
function schedule(id: string): void {
  const work = () => runJob(id).catch((error: unknown) => logServerError(`job ${id}`, error));
  try {
    after(work);
  } catch {
    // Outside a request (a script, a test) nothing holds a response, so start it now.
    void work();
  }
}

/** Runs a failed job again, as the same job with the same input. */
export async function retryJob(id: string): Promise<boolean> {
  const { count } = await prisma.job.updateMany({
    where: { id, status: JobStatus.FAILED },
    data: { status: JobStatus.QUEUED, step: null, error: null, result: Prisma.DbNull, startedAt: null, finishedAt: null },
  });
  if (count === 0) return false;
  schedule(id);
  return true;
}

/**
 * Stops a queued or running job; it ends as failed with "Cancelled.". Works
 * from any instance: a run that's going on elsewhere finds the row ended at
 * its next step and stops there.
 */
export async function cancelJob(id: string): Promise<void> {
  const { count } = await prisma.job.updateMany({
    where: { id, status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } },
    data: { status: JobStatus.FAILED, error: JOB_MESSAGES.cancelled, finishedAt: new Date() },
  });
  if (count > 0) controllers.get(id)?.abort();
}

/** Stops every queued or running job that works on an application, e.g. before it's deleted. */
export async function cancelApplicationJobs(applicationId: string): Promise<void> {
  const unfinished = await prisma.job.findMany({
    where: { applicationId, status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } },
    select: { id: true },
  });
  for (const job of unfinished) await cancelJob(job.id);
}

/** Calls `listener` with the job's state whenever it changes, until it's finished; returns how to stop. Reads the row, so any instance can follow it. */
export function subscribeJob(id: string, listener: Listener): () => void {
  let stopped = false;
  let last: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
  };
  const check = async (): Promise<void> => {
    try {
      const job = await getJob(id);
      if (stopped) return;
      // Gone (deleted, or its application with it): nothing more will come.
      if (!job) return stop();
      const json = JSON.stringify(job);
      if (json !== last) {
        last = json;
        listener(job);
      }
      if (isFinished(job)) return stop();
    } catch {
      // Offline for a moment: try again.
    }
    if (!stopped) timer = setTimeout(check, FOLLOW_MS);
  };
  void check();
  return stop;
}

/** Ends a job's row, unless it was ended meanwhile (cancelled, or deleted with its application). */
async function finish(
  id: string,
  data: { status: JobStatus; result?: Prisma.InputJsonValue; error?: string },
): Promise<void> {
  await prisma.job.updateMany({ where: { id, status: JobStatus.RUNNING }, data: { ...data, finishedAt: new Date() } });
}

async function concurrency(): Promise<number> {
  try {
    return providerOption((await loadAiConfig()).provider).local ? LOCAL_CONCURRENCY : HOSTED_CONCURRENCY;
  } catch {
    return LOCAL_CONCURRENCY;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Makes claims wait for each other, so two jobs can't both take the last free slot. */
const CLAIM_LOCK = 621746011;

/**
 * Marks a queued job as running, if it still is queued and there's room for it: beside the others
 * always, else while fewer than the limit run here and elsewhere. Counted from the rows, under a
 * lock, so every instance sees the same jobs running and none passes the limit.
 */
async function claim(id: string, type: string): Promise<boolean> {
  const free = Boolean(state.definitions.get(type)?.beside);
  const limit = free ? Infinity : await concurrency();
  const beside = [...state.definitions.values()].filter((definition) => definition.beside).map((definition) => definition.type);
  return prisma.$transaction(async (tx) => {
    await lockForTransaction(tx, CLAIM_LOCK);
    if (!free && (await tx.job.count({ where: { status: JobStatus.RUNNING, type: { notIn: beside } } })) >= limit) return false;
    const { count } = await tx.job.updateMany({
      where: { id, status: JobStatus.QUEUED },
      data: { status: JobStatus.RUNNING, startedAt: new Date() },
    });
    return count > 0;
  });
}

/** Runs a queued job once there's room for it; stops as soon as the row says it's no longer queued. */
async function runJob(id: string): Promise<void> {
  // Job types register when their module loads; make sure they all have.
  await import("./definitions");
  for (;;) {
    const job = await prisma.job.findUnique({ where: { id }, select: { type: true, status: true } });
    if (job?.status !== JobStatus.QUEUED) return;
    // A claim that can't get a connection or the lock in time just tries again.
    if (await claim(id, job.type).catch(() => false)) return execute(id);
    await sleep(WAIT_MS);
  }
}

async function execute(id: string): Promise<void> {
  const controller = new AbortController();
  controllers.set(id, controller);
  let type: string | undefined;
  try {
    const job = await prisma.job.findUnique({ where: { id }, select: { type: true, input: true } });
    // Deleted between starting and here: nothing to do.
    if (!job) return;
    type = job.type;
    const definition = state.definitions.get(job.type);
    if (!definition) throw new Error(`No job type "${job.type}" is defined.`);

    const result = await definition.run(definition.input.parse(job.input), {
      id,
      signal: controller.signal,
      step: async (name) => {
        // Deleted or cancelled meanwhile: there's no one left to do it for.
        const { count } = await prisma.job.updateMany({ where: { id, status: JobStatus.RUNNING }, data: { step: name } });
        if (count === 0) controller.abort();
      },
    });
    // A NUL character can't be saved; the schema checks the result without them, as it will be saved.
    await finish(id, { status: JobStatus.DONE, result: definition.result.parse(withoutNul(result)) as Prisma.InputJsonValue });
  } catch (error) {
    // AI failures already say what to do; anything else is logged and kept vague.
    const message = controller.signal.aborted
      ? JOB_MESSAGES.cancelled
      : error instanceof AiError
        ? error.message
        : JOB_MESSAGES.failed;
    if (!(error instanceof AiError) && !controller.signal.aborted) logServerError(`job ${id}`, error);
    // What kind of AI failure, and the server's status and error type, never its message (public issue 128).
    if (error instanceof AiError && !controller.signal.aborted) {
      logServerWarning(`job ${id}`, `${type ?? "job"} failed: AI ${error.kind}${error.detail ? ` (${error.detail})` : ""}`);
    }
    await finish(id, { status: JobStatus.FAILED, error: message }).catch((cause: unknown) => logServerError(`job ${id}`, cause));
  } finally {
    controllers.delete(id);
  }
}

/**
 * Called once at startup: jobs a previous process left queued or running
 * can't finish, so they're marked failed and the page offers Retry.
 */
export async function recoverInterruptedJobs(): Promise<number> {
  const { count } = await prisma.job.updateMany({
    where: { status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } },
    data: { status: JobStatus.FAILED, error: JOB_MESSAGES.interrupted, finishedAt: new Date() },
  });
  return count;
}
