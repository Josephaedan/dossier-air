import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { MockProvider } from "../ai/providers/mock";
import { type FoundPosting, type SearchQuery } from "@/lib/job-search/search";
import type { JobContext } from "@/lib/jobs/runner";
import { saveSettings, loadSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase } from "@/test/db";

import { agentScanJob } from "./jobs";
import { runAgentScan, runAgentStep } from "./run";
import { saveAgentSearch } from "./searches";
import { reserveRun } from "./runs";
import { startDueRun } from "./schedule";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("./scan-lock", async (original) => {
  const { withAgentScanLock } = await original<typeof import("./scan-lock")>();
  const { testDatabaseUrl } = await import("@/test/db");
  return { withAgentScanLock: <T>(work: (signal: AbortSignal) => Promise<T>) => withAgentScanLock(work, testDatabaseUrl()) };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "a".repeat(32) } }));
vi.mock("@/lib/jobs/runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jobs/runner")>()),
  startJob: vi.fn(async () => "next-job"),
}));
vi.mock("@/lib/notifications/notify", () => ({ emit: vi.fn(async () => 0) }));
vi.mock("@/lib/jobs/zip-pdfs", () => ({ removeOldZips: async () => {} }));
vi.mock("@/lib/profile-data", async () => {
  const { demoProfile } = await import("@/lib/demo-profile");
  return { loadProfile: vi.fn(async () => demoProfile()) };
});

const fake = vi.hoisted(() => ({
  postings: [] as FoundPosting[],
  searches: 0,
  scores: [] as string[],
  onScore: (() => {}) as (title: string) => void,
}));
vi.mock("@/lib/job-search", () => ({
  searchPostings: vi.fn(async () => {
    fake.searches += 1;
    return { postings: fake.postings, next: "page-2" };
  }),
}));
vi.mock("@/lib/job-search/config", () => ({
  loadJobSearchConfig: vi.fn(async () => ({
    saved: true,
    freehire: { url: "https://freehire.me" },
    portals: [{ id: "JSEARCH", on: true, fields: {}, keys: {}, acceptedAt: null }],
  })),
  enabledPortals: (config: { portals: { id: string; on: boolean }[] }) => config.portals.filter((portal) => portal.on).map((portal) => portal.id),
  agentPortal: () => "JSEARCH",
  credentialsFor: () => ({ key: "jsearch-key", host: "openwebninja" }),
  requestContext: () => ({}),
}));
vi.mock("@/lib/ai/config", () => ({ isAiConfigured: async () => true }));
vi.mock("@/lib/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai")>()),
  getAiProvider: async () =>
    new MockProvider({
      reply: async (call) => {
        const { factorsAnswer, scoredPosting } = await import("@/test/scoring");
        const { title } = scoredPosting(call);
        fake.scores.push(title);
        fake.onScore(title);
        return factorsAnswer(call, "mid");
      },
    }),
}));

const prisma = () => db.client!;
const query: SearchQuery = { keywords: "Product designer", place: "Rotterdam", country: "nl", radiusKm: 25, remoteOnly: false, postedWithin: "any" };
const now = new Date("2026-10-20T08:00:00Z");
const hour = 60 * 60 * 1000;

const posting = (id: string, title: string): FoundPosting => ({
  source: "JSEARCH",
  externalId: id,
  title,
  company: `Company ${id}`,
  place: "Rotterdam",
  remote: false,
  salary: "",
  postedAt: "2026-10-18T00:00:00Z",
  url: `https://jobs.example/${id}`,
  via: "LinkedIn",
  description: `${title} at Company ${id}.`,
  complete: false,
});
// Seven postings: a scoring step takes at most five of them.
const seven = ["a", "b", "c", "d", "e", "f", "g"].map((id) => posting(id, `Product Designer ${id}`));

const context = (abort?: AbortController): JobContext => ({
  id: "agent-job",
  step: async () => {},
  signal: (abort ?? new AbortController()).signal,
});

/** Steps until the run says it has no more to do, as the schedule calls would. */
async function stepToEnd(at = now) {
  const results = [];
  for (;;) {
    const result = await runAgentStep({ manual: false }, context(), at);
    results.push(result);
    if (!result.more) return results;
  }
}

beforeEach(async () => {
  await resetDatabase(prisma());
  Object.assign(fake, { postings: seven, searches: 0, scores: [], onScore: () => {} });
  await saveSettings({ agentEnabled: true, agentMaxScores: 20 });
  await saveAgentSearch({ name: "My search", query, sort: 0, enabled: true });
  await saveAgentSearch({ name: "Second", query: { ...query, keywords: "Second query" }, sort: 1, enabled: true });
});
afterAll(() => prisma().$disconnect());

describe("a run over several schedule calls (#11)", () => {
  it("does one search or one batch of at most five scores per call, and finishes with the same result", async () => {
    const results = await stepToEnd();
    // Two searches, the scoring start, two scoring batches (five, then two), and the finish.
    expect(results.map((result) => result.more)).toEqual([true, true, true, true, true, false]);
    expect(fake.searches).toBe(2);
    expect(fake.scores).toHaveLength(7);
    const last = results.at(-1)!;
    expect(last).toMatchObject({ found: 14, scored: 7 });
    expect(await prisma().agentCandidate.count()).toBe(7);
    const [run] = (await loadSettings()).agentRuns;
    expect(run.message).toBe(last.message);
    expect(run.searches).toHaveLength(2);
  });

  it("gives the same result as one call does (runAgentScan is the whole run)", async () => {
    const result = await runAgentScan({ manual: false }, context(), now);
    expect(result).toMatchObject({ scored: 7, found: 14 });
    expect(fake.searches).toBe(2);
  });

  it("resumes a run interrupted between steps without repeating finished searches or scores", async () => {
    // Two searches and the scoring start are done; the next call is cancelled before it scores anything.
    await runAgentStep({ manual: false }, context(), now);
    await runAgentStep({ manual: false }, context(), now);
    await runAgentStep({ manual: false }, context(), now);
    const cancelled = new AbortController();
    cancelled.abort();
    expect((await runAgentStep({ manual: false }, context(cancelled), now)).more).toBe(false);
    expect((await loadSettings()).agentRuns[0].message).toBeNull();
    // The next call picks it up from the database.
    const resumed = await stepToEnd();
    expect(resumed.at(-1)).toMatchObject({ scored: 7 });
    expect(fake.searches).toBe(2);
    expect(new Set(fake.scores).size).toBe(7);
    expect(fake.scores).toHaveLength(7);
  });

  it("keeps the reserved requests of the plan across calls, at their own slots", async () => {
    await runAgentStep({ manual: false }, context(), now);
    const [run] = (await loadSettings()).agentRuns;
    expect(run.plan).toHaveLength(2);
    expect(run.sourceRequests).toBe(2);
    // A second run within the day is refused while this one is still open: its budget is its own.
    await stepToEnd();
    expect((await loadSettings()).agentRuns[0].sourceRequestPortals).toEqual(["JSEARCH", "JSEARCH"]);
  });

  it("closes a run that stopped for more than two days as interrupted, and never resumes it", async () => {
    const plan = [{ searchId: (await prisma().agentSearch.findFirstOrThrow({ where: { name: "My search" } })).id, portals: ["JSEARCH"] }];
    await reserveRun(new Date(now.getTime() - 3 * 24 * hour), false, ["JSEARCH"], "UTC", plan);
    await runAgentStep({ manual: false }, context(), now);
    const old = (await loadSettings()).agentRuns.find((run) => run.at.startsWith("2026-10-17"))!;
    expect(old.message).toContain("interrupted");
    expect(fake.searches).toBeGreaterThan(0);
  });
});

describe("the schedule and the job over several calls (#11)", () => {
  it("resumes an open run at the next schedule call, whatever the hour, and queues the next step", async () => {
    const { startJob } = await import("@/lib/jobs/runner");
    await runAgentStep({ manual: false }, context(), now);
    vi.mocked(startJob).mockClear();
    expect(await startDueRun(new Date("2026-10-20T03:00:00Z"))).toBe("next-job");
    expect(startJob).toHaveBeenCalledWith(expect.objectContaining({ type: "agent-scan" }), { manual: false }, { key: "agent" });
  });

  it("the job asks for its next step after each step that isn't the last", async () => {
    const { startJob } = await import("@/lib/jobs/runner");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-20T08:05:00Z"));
    try {
      vi.mocked(startJob).mockClear();
      await agentScanJob.run({ manual: false }, context());
      expect(startJob).toHaveBeenCalledWith(agentScanJob, { manual: false }, { key: "agent" });
      vi.mocked(startJob).mockClear();
      // Run to its end: the last step doesn't ask for another.
      while ((await agentScanJob.run({ manual: false }, context())).more) vi.mocked(startJob).mockClear();
      expect(startJob).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
