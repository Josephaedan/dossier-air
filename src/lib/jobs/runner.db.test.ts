import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { AiError } from "@/lib/ai/errors";
import { createTestClient, resetDatabase } from "@/test/db";

import { cancelApplicationJobs, cancelJob, defineJob, findUnfinishedJobs, getJob, retryJob, STALLED_AFTER_MS, startJob, subscribeJob } from "./runner";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
const ai = vi.hoisted(() => ({ provider: "AI_GATEWAY" }));
vi.mock("@/lib/ai/config", () => ({ loadAiConfig: async () => ({ provider: ai.provider }) }));
vi.spyOn(console, "error").mockImplementation(() => {});
vi.spyOn(console, "warn").mockImplementation(() => {});

const prisma = () => db.client!;

// `after` runs work once the response is sent; outside a request it would throw. Here it runs the
// work at once, or, while `hold` is set, keeps it for the test to run, as a later request would.
const later = vi.hoisted(() => ({ hold: false, queued: [] as Array<() => unknown> }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (work: () => unknown) => {
    if (later.hold) later.queued.push(work);
    else void work();
  },
}));
const runLater = () => {
  for (const work of later.queued.splice(0)) void work();
};

/** Waits until `check` passes, for work that runs in the background. */
async function eventually(check: () => Promise<void>, timeout = 3000) {
  const started = Date.now();
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() - started > timeout) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}
const status = async (id: string) => expect((await getJob(id))?.status);
/** Sets a job's last update to `ageMs` ago, as if nothing had happened to it since. */
const makeStale = (id: string, ageMs: number) => prisma().$executeRaw`UPDATE "Job" SET "updatedAt" = ${new Date(Date.now() - ageMs)} WHERE id = ${id}`;

// A job whose run waits until the test lets it go.
const gates = new Map<string, () => void>();
const gated = defineJob({
  type: "test-gated",
  input: z.object({ name: z.string(), fail: z.enum(["no", "error", "ai"]).default("no") }),
  result: z.object({ greeting: z.string() }),
  async run({ name, fail }, { step, signal }) {
    await step("Waiting");
    await new Promise<void>((resolve, reject) => {
      // Cancelled while reporting its step: the abort event has already fired.
      if (signal.aborted) return reject(signal.reason);
      gates.set(name, resolve);
      signal.addEventListener("abort", () => reject(signal.reason));
    });
    await step("Greeting");
    if (fail === "error") throw new Error("database exploded: secret details");
    if (fail === "ai") throw AiError.of("unreachable", "ECONNREFUSED");
    return { greeting: `Hello, ${name}` };
  },
});
const release = (name: string) => eventually(async () => {
  const open = gates.get(name);
  expect(open).toBeDefined();
  gates.delete(name);
  open!();
});

beforeEach(async () => {
  await resetDatabase(prisma());
  ai.provider = "AI_GATEWAY";
  later.hold = false;
  later.queued.length = 0;
});
afterAll(() => prisma().$disconnect());

describe("the job runner", () => {
  it("runs a job in the background with named steps and keeps its result (E6-7)", async () => {
    const seen: string[] = [];
    const id = await startJob(gated, { name: "Jane", fail: "no" }, { key: "application:1" });
    const stop = subscribeJob(id, (job) => seen.push(`${job.status}${job.step ? ` · ${job.step}` : ""}`));
    await eventually(async () => expect(seen).toContain("RUNNING · Waiting"));
    await release("Jane");
    await eventually(async () => expect(seen.at(-1)).toBe("DONE · Greeting"));
    stop();
    expect(await getJob(id)).toMatchObject({ step: "Greeting", error: null, result: { greeting: "Hello, Jane" } });
    const row = await prisma().job.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ type: "test-gated", key: "application:1", input: { name: "Jane", fail: "no" } });
    expect(row.startedAt).not.toBeNull();
    expect(row.finishedAt).not.toBeNull();
  });

  it("saves a result whose text holds a NUL character, which PostgreSQL's jsonb refuses", async () => {
    const nul = defineJob({
      type: "test-nul",
      input: z.object({}),
      result: z.object({
        text: z.string(),
        list: z.array(z.string()),
        nested: z.object({ deep: z.array(z.object({ note: z.string().nullable(), count: z.number() })) }),
      }),
      run: async () => ({
        text: "a\u0000b",
        list: ["\u0000", "c\\u0000d"],
        nested: { deep: [{ note: "x\u0000", count: 2 }, { note: null, count: 0 }] },
      }),
    });
    const id = await startJob(nul, {});
    await eventually(async () => (await status(id)).toBe("DONE"));
    // A literal backslash-u-0-0-0-0 in the text is not a NUL and stays; null and numbers are untouched.
    expect((await getJob(id))?.result).toEqual({
      text: "ab",
      list: ["", "c\\u0000d"],
      nested: { deep: [{ note: "x", count: 2 }, { note: null, count: 0 }] },
    });
  });

  it("checks a result's schema on the text without its NUL characters", async () => {
    const lone = defineJob({
      type: "test-nul-lone",
      input: z.object({}),
      result: z.object({ text: z.string().min(1) }),
      run: async () => ({ text: "\u0000" }),
    });
    const id = await startJob(lone, {});
    await eventually(async () => (await status(id)).toBe("FAILED"));
  });

  it("keeps AI errors' plain words and hides everything else", async () => {
    const ai = await startJob(gated, { name: "Ai", fail: "ai" });
    const other = await startJob(gated, { name: "Other", fail: "error" });
    await release("Ai");
    await eventually(async () => (await status(ai)).toBe("FAILED"));
    await release("Other");
    await eventually(async () => (await status(other)).toBe("FAILED"));
    expect((await getJob(ai))?.error).toBe("Couldn't reach the server. Check the address and that it's running.");
    expect((await getJob(other))?.error).toBe("Something went wrong while working on this. Try again.");
     // The kind and the server's status for the log, which the page leaves out (public issue 128).
    expect(console.warn).toHaveBeenCalledWith(`[job ${ai}] test-gated failed: AI unreachable (ECONNREFUSED)`);
  });

  it("retries a failed job as the same job, without a duplicate", async () => {
    const id = await startJob(gated, { name: "Retry", fail: "ai" });
    await release("Retry");
    await eventually(async () => (await status(id)).toBe("FAILED"));
    expect(await retryJob(id)).toBe(true);
    await eventually(async () => (await status(id)).toBe("RUNNING"));
    expect(await retryJob(id)).toBe(false);
    await release("Retry");
    await eventually(async () => (await status(id)).toBe("FAILED"));
    expect(await prisma().job.count()).toBe(1);
  });

  it("runs a job after the response, not while starting it (A6a)", async () => {
    later.hold = true;
    const id = await startJob(gated, { name: "Later", fail: "no" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    (await status(id)).toBe("QUEUED");
    expect(later.queued).toHaveLength(1);
    later.hold = false;
    runLater();
    await eventually(async () => (await status(id)).toBe("RUNNING"));
    await release("Later");
    await eventually(async () => (await status(id)).toBe("DONE"));
  });

  it("keeps no state between requests: another instance cancels a running job from its row (A6a)", async () => {
    const id = await startJob(gated, { name: "Elsewhere", fail: "no" });
    await eventually(async () => (await status(id)).toBe("RUNNING"));
    vi.resetModules();
    const another = await import("./runner");
    await another.cancelJob(id);
    expect(await getJob(id)).toMatchObject({ status: "FAILED", error: "Cancelled." });
    await release("Elsewhere");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await getJob(id)).toMatchObject({ status: "FAILED", error: "Cancelled." });
  });

  it("cancels a queued job from another instance, and its run then does nothing (A6a)", async () => {
    later.hold = true;
    const id = await startJob(gated, { name: "Waiting elsewhere", fail: "no" });
    vi.resetModules();
    const another = await import("./runner");
    await another.cancelJob(id);
    expect(await getJob(id)).toMatchObject({ status: "FAILED", error: "Cancelled." });
    later.hold = false;
    runLater();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(gates.has("Waiting elsewhere")).toBe(false);
    expect(await getJob(id)).toMatchObject({ status: "FAILED", error: "Cancelled." });
  });

  it("follows a job's progress from another instance, through its row (A6a)", async () => {
    const id = await startJob(gated, { name: "Followed", fail: "no" });
    await eventually(async () => (await status(id)).toBe("RUNNING"));
    vi.resetModules();
    const another = await import("./runner");
    const seen: string[] = [];
    const stop = another.subscribeJob(id, (job) => seen.push(job.status));
    await release("Followed");
    await eventually(async () => expect(seen.at(-1)).toBe("DONE"));
    stop();
  });

  it("runs up to three jobs at once, with a hosted provider, and queues the fourth (ADR-0005)", async () => {
    ai.provider = "ANTHROPIC";
    const names = ["A", "B", "C", "D"];
    const ids: string[] = [];
    for (const name of names) ids.push(await startJob(gated, { name, fail: "no" }));
    const statuses = async () => Promise.all(ids.map(async (id) => (await getJob(id))?.status));
    const count = (all: unknown[], value: string) => all.filter((s) => s === value).length;
    await eventually(async () => expect(count(await statuses(), "RUNNING")).toBe(3));
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Any one of the four may be the one that waits: slots aren't handed out in order.
    const now = await statuses();
    expect(count(now, "RUNNING")).toBe(3);
    const waiting = now.indexOf("QUEUED");
    expect(waiting).toBeGreaterThanOrEqual(0);
    await release(names[(waiting + 1) % 4]);
    await eventually(async () => (await status(ids[waiting])).toBe("RUNNING"));
    for (const [i, name] of names.entries()) if (i !== (waiting + 1) % 4) await release(name);
    await eventually(async () => expect(count(await statuses(), "DONE")).toBe(4));
  });

  it("cancels an application's unfinished jobs, and only those", async () => {
    await prisma().application.createMany({ data: [{ id: "app-1" }, { id: "app-2" }] });
    const running = await startJob(gated, { name: "Mine", fail: "no" }, { applicationId: "app-1" });
    const queued = await startJob(gated, { name: "Mine too", fail: "no" }, { applicationId: "app-1" });
    const other = await startJob(gated, { name: "Theirs", fail: "no" }, { applicationId: "app-2" });
    await eventually(async () => (await status(running)).toBe("RUNNING"));
    await cancelApplicationJobs("app-1");
    await eventually(async () => {
      expect(await getJob(running)).toMatchObject({ status: "FAILED", error: "Cancelled." });
      expect(await getJob(queued)).toMatchObject({ status: "FAILED", error: "Cancelled." });
    });
    expect(await prisma().job.findUniqueOrThrow({ where: { id: other } })).toMatchObject({ applicationId: "app-2" });
    await eventually(async () => (await status(other)).toBe("RUNNING"));
    await release("Theirs");
    await eventually(async () => (await status(other)).toBe("DONE"));
  });

  it("ends a job deleted while it runs without an error", async () => {
    const id = await startJob(gated, { name: "Deleted", fail: "no" });
    await eventually(async () => (await status(id)).toBe("RUNNING"));
    vi.mocked(console.error).mockClear();
    await prisma().job.delete({ where: { id } });
    await release("Deleted");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(console.error).not.toHaveBeenCalled();
  });

  it("cancels a running or a queued job", async () => {
    const running = await startJob(gated, { name: "Running", fail: "no" });
    const queued = await startJob(gated, { name: "Queued", fail: "no" });
    await eventually(async () => (await status(running)).toBe("RUNNING"));
    await cancelJob(queued);
    await cancelJob(running);
    await eventually(async () => {
      expect(await getJob(running)).toMatchObject({ status: "FAILED", error: "Cancelled." });
      expect(await getJob(queued)).toMatchObject({ status: "FAILED", error: "Cancelled." });
    });
  });

  it("fails a running job that made no progress past the limit, and retries it from its input", async () => {
    const id = await startJob(gated, { name: "Stalled", fail: "no" });
    await eventually(async () => (await status(id)).toBe("RUNNING"));
    await makeStale(id, STALLED_AFTER_MS + 1000);
    expect(await getJob(id)).toMatchObject({ status: "FAILED", error: "Stopped without finishing. Try again." });
    expect(await retryJob(id)).toBe(true);
    await eventually(async () => (await status(id)).toBe("RUNNING"));
    await release("Stalled");
    await eventually(async () => (await status(id)).toBe("DONE"));
    expect(await getJob(id)).toMatchObject({ error: null, result: { greeting: "Hello, Stalled" } });
    expect(await prisma().job.count()).toBe(1);
  });

  it("lists a stalled job as failed, not as unfinished", async () => {
    const id = await startJob(gated, { name: "Listed", fail: "no" }, { key: "stall:list" });
    await eventually(async () => (await status(id)).toBe("RUNNING"));
    await makeStale(id, STALLED_AFTER_MS + 1000);
    expect(await findUnfinishedJobs("stall:list")).toEqual([]);
    expect(await prisma().job.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "FAILED", error: "Stopped without finishing. Try again." });
  });

  it("does not fail a running job that made progress within the limit", async () => {
    const id = await startJob(gated, { name: "Progressing", fail: "no" }, { key: "progress:1" });
    await eventually(async () => (await status(id)).toBe("RUNNING"));
    await makeStale(id, STALLED_AFTER_MS - 60_000);
    expect(await getJob(id)).toMatchObject({ status: "RUNNING" });
    expect(await findUnfinishedJobs("progress:1")).toHaveLength(1);
    await release("Progressing");
    await eventually(async () => (await status(id)).toBe("DONE"));
  });

  it("does not let stalled jobs hold the hosted slots", async () => {
    ai.provider = "ANTHROPIC";
    await prisma().job.createMany({
      data: [1, 2, 3].map(() => ({ type: "test-gated", status: "RUNNING" as const, input: { name: "Old", fail: "no" } })),
    });
    const stale = await prisma().job.findMany({ where: { status: "RUNNING" }, select: { id: true } });
    for (const { id } of stale) await makeStale(id, STALLED_AFTER_MS + 1000);
    const id = await startJob(gated, { name: "Fresh", fail: "no" });
    await eventually(async () => (await status(id)).toBe("RUNNING"));
    await release("Fresh");
    await eventually(async () => (await status(id)).toBe("DONE"));
  });
});
