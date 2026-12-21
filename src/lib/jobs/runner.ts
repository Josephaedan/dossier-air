import "server-only";

import type { z } from "zod";

import { after } from "next/server";

import { Prisma } from "@/generated/prisma/client";
import { JobStatus } from "@/generated/prisma/enums";
import { AiError } from "@/lib/ai/errors";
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
  /**
   * Where a job that can't run in just any function is run instead (#62: the
   * render needs Chromium, which only some Vercel functions ship). Called
   * wherever the job is started, resumed or retried, instead of running it
   * there: it returns true once the job has been handed on (whoever got it
   * runs it with `scheduleJobHere`), false to run it here after all. A job it can't
   * hand on is failed with the error's message if that's a `JobHandOffError`.
   */
  handOff?: (id: string) => Promise<boolean>;
};

/** A job that couldn't be handed on; its message is stored on the job, so it must be safe to show. */
export class JobHandOffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobHandOffError";
  }
}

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
  stalled: "Stopped without finishing. Try again.",
  neverStarted: "Never started: the function that queued it stopped first. Try again.",
  cancelled: "Cancelled.",
} as const;

/**
 * How long a running job may go without progress (every step, and its start, moves the row's
 * updatedAt) before it's reported as stopped. Vercel's default function duration limit is 300 s;
 * this sits a little above it, so a job whose function is still alive is never failed early.
 */
export const STALLED_AFTER_MS = 330 * 1000;
/** Jobs at once, whichever hosted provider (ADR-0005). */
const HOSTED_CONCURRENCY = 3;
/** How often a job waiting for a free slot looks again. */
const WAIT_MS = 200;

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

/**
 * Marks the running jobs matching `where` that have made no progress past the limit as failed, so
 * their page offers Retry. A job whose function was killed never writes its own end.
 */
export async function failStalledJobs(where: Prisma.JobWhereInput, db: Pick<typeof prisma, "job"> = prisma): Promise<void> {
  await db.job.updateMany({
    where: { ...where, status: JobStatus.RUNNING, updatedAt: { lt: new Date(Date.now() - STALLED_AFTER_MS) } },
    data: { status: JobStatus.FAILED, error: JOB_MESSAGES.stalled, finishedAt: new Date() },
  });
}

export async function getJob(id: string): Promise<JobView | null> {
  await failStalledJobs({ id });
  return prisma.job.findUnique({ where: { id }, select: VIEW_FIELDS });
}

/** The newest job for something on screen, e.g. "application:<id>", to reattach after a reload. */
export async function findLatestJob(key: string): Promise<JobView | null> {
  await failStalledJobs({ key });
  return prisma.job.findFirst({ where: { key }, orderBy: { createdAt: "desc" }, select: VIEW_FIELDS });
}

/** Jobs for something on screen that are still queued or running, oldest first, with their input. */
export async function findUnfinishedJobs(key: string): Promise<{ id: string; type: string; input: unknown }[]> {
  await failStalledJobs({ key });
  return prisma.job.findMany({
    where: { key, status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } },
    orderBy: { createdAt: "asc" },
    select: { id: true, type: true, input: true },
  });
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
  scheduleJob(job.id);
  return job.id;
}

/** Runs the job after the response that started it, here; its row says whether it's still wanted. On Vercel a job with a `handOff` is handed on instead. */
export function scheduleJob(id: string): void {
  afterResponse(id, {});
}

/**
 * Runs a job that was handed on (`handOff`), here, after the response that accepted it. It only
 * runs if the row is still queued, so a repeated call does nothing.
 */
export function scheduleJobHere(id: string): void {
  afterResponse(id, { here: true });
}

function afterResponse(id: string, options: { here?: boolean }): void {
  const work = () => runJob(id, options).catch((error: unknown) => logServerError(`job ${id}`, error));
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
  scheduleJob(id);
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

/** Ends a job's row, unless it was ended meanwhile (cancelled, or deleted with its application). */
async function finish(
  id: string,
  data: { status: JobStatus; result?: Prisma.InputJsonValue; error?: string },
): Promise<void> {
  await prisma.job.updateMany({ where: { id, status: JobStatus.RUNNING }, data: { ...data, finishedAt: new Date() } });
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
  const limit = free ? Infinity : HOSTED_CONCURRENCY;
  const beside = [...state.definitions.values()].filter((definition) => definition.beside).map((definition) => definition.type);
  return prisma.$transaction(async (tx) => {
    await lockForTransaction(tx, CLAIM_LOCK);
    // A stalled job holds no slot: fail it first, so it doesn't count against the limit.
    await failStalledJobs({}, tx);
    if (!free && (await tx.job.count({ where: { status: JobStatus.RUNNING, type: { notIn: beside } } })) >= limit) return false;
    const { count } = await tx.job.updateMany({
      where: { id, status: JobStatus.QUEUED },
      data: { status: JobStatus.RUNNING, startedAt: new Date() },
    });
    return count > 0;
  });
}

/**
 * Ends a job that is still queued as failed: one that couldn't be handed on, or whose
 * caller stopped before it could. Without this it would stay queued for good.
 */
async function failQueuedJob(id: string, error: string): Promise<void> {
  await prisma.job.updateMany({ where: { id, status: JobStatus.QUEUED }, data: { status: JobStatus.FAILED, error, finishedAt: new Date() } });
}

/**
 * Fails the queued jobs matching `where` that nothing has picked up for longer than a function
 * may run: their caller stopped before it could hand them on, and a queued job that is never run
 * would make everything that waits for it wait for good.
 */
export async function failStrandedJobs(where: Prisma.JobWhereInput, db: Pick<typeof prisma, "job"> = prisma): Promise<void> {
  await db.job.updateMany({
    where: { ...where, status: JobStatus.QUEUED, updatedAt: { lt: new Date(Date.now() - STALLED_AFTER_MS) } },
    data: { status: JobStatus.FAILED, error: JOB_MESSAGES.neverStarted, finishedAt: new Date() },
  });
}

/** Runs a queued job once there's room for it; stops as soon as the row says it's no longer queued. */
async function runJob(id: string, { here = false }: { here?: boolean } = {}): Promise<void> {
  // Job types register when their module loads; make sure they all have.
  await import("./definitions");
  const first = await prisma.job.findUnique({ where: { id }, select: { type: true, status: true } });
  if (first?.status !== JobStatus.QUEUED) return;
  const handOff = here ? undefined : state.definitions.get(first.type)?.handOff;
  if (handOff) {
    try {
      if (await handOff(id)) return;
    } catch (error) {
      if (error instanceof JobHandOffError) logServerWarning(`job ${id}`, error.message);
      else logServerError(`job ${id}`, error);
      return failQueuedJob(id, error instanceof JobHandOffError ? error.message : JOB_MESSAGES.failed);
    }
  }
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
