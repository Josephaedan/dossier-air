import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { MockProvider } from "../ai/providers/mock";
import { type FoundPosting, type SearchQuery } from "@/lib/job-search/search";
import { startJob, type JobContext } from "@/lib/jobs/runner";
import { saveSettings, loadSettings } from "@/lib/settings-data";
import { snapshotJobSearch } from "@/lib/job-search/config";
import { createTestClient, resetDatabase } from "@/test/db";

import { agentScanJob } from "./jobs";
import { runAgentScan, runAgentStep } from "./run";
import { saveAgentSearch } from "./searches";
import { reserveRun, updateRun } from "./runs";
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
  portals: [{ id: "JSEARCH", host: "openwebninja" }] as { id: string; host: string }[],
  searches: 0,
  /** The portal each search asked, in order, and the host it asked with. */
  asked: [] as string[],
  hosts: [] as string[],
  scores: [] as string[],
  /** How well the mock model finds each posting fits: "high" covers its requirements, so drafts are asked for. */
  fit: "mid" as "high" | "mid" | "low",
  onScore: (() => {}) as (title: string) => void,
}));
vi.mock("@/lib/job-search", () => ({
  searchPostings: vi.fn(async (source: string, fields: { host: string }) => {
    fake.searches += 1;
    fake.asked.push(source);
    fake.hosts.push(fields.host);
    return { postings: fake.postings, next: "page-2" };
  }),
}));
vi.mock("@/lib/job-search/config", () => {
  const configOf = (snapshot: { portals: { id: string; host: string }[] }) => ({
    saved: true,
    freehire: { url: "https://freehire.me" },
    portals: snapshot.portals.map((portal) => ({ id: portal.id, on: true, host: portal.host })),
  });
  return {
    snapshotJobSearch: vi.fn(async () => ({ portals: fake.portals.map((portal) => ({ ...portal })) })),
    configOf,
    loadJobSearchConfig: vi.fn(async () => configOf({ portals: fake.portals })),
    enabledPortals: (config: { portals: { id: string; on: boolean }[] }) => config.portals.filter((portal) => portal.on).map((portal) => portal.id),
    agentPortal: () => "JSEARCH",
    credentialsFor: (config: { portals: { id: string; host: string }[] }, id: string) => ({ key: "jsearch-key", host: config.portals.find((portal) => portal.id === id)?.host }),
    requestContext: () => ({}),
  };
});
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
        return factorsAnswer(call, fake.fit);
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

/** Steps until the run says it has no more to do, as the schedule calls (or Run now) would. */
async function stepToEnd(at = now, manual = false) {
  const results = [];
  for (;;) {
    const result = await runAgentStep({ manual }, context(), at);
    results.push(result);
    if (!result.more) return results;
  }
}

beforeEach(async () => {
  await resetDatabase(prisma());
  Object.assign(fake, { postings: seven, portals: [{ id: "JSEARCH", host: "openwebninja" }], searches: 0, asked: [], hosts: [], scores: [], fit: "mid", onScore: () => {} });
  vi.mocked(startJob).mockReset();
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

  it("refuses a second run within the day while one is open: later calls take the open run's next step", async () => {
    await runAgentStep({ manual: false }, context(), now);
    const later = new Date(now.getTime() + 2 * hour);
    // A scheduled call later the same day, then Run now: neither admits a second run.
    await runAgentStep({ manual: false }, context(), later);
    expect((await loadSettings()).agentRuns).toHaveLength(1);
    await stepToEnd(later, true);
    expect((await loadSettings()).agentRuns).toHaveLength(1);
    expect(fake.searches).toBe(2);
  });

  it("closes a run that stopped for more than two days as interrupted, and never resumes its searches", async () => {
    const plan = [{ searchId: (await prisma().agentSearch.findFirstOrThrow({ where: { name: "My search" } })).id, portals: ["JSEARCH"] }];
    await reserveRun(new Date(now.getTime() - 3 * 24 * hour), false, ["JSEARCH"], "UTC", plan, await snapshotJobSearch());
    await runAgentStep({ manual: false }, context(), now);
    const old = (await loadSettings()).agentRuns.find((run) => run.at.startsWith("2026-10-17"))!;
    expect(old.message).toContain("interrupted");
    expect(old.searches ?? []).toEqual([]);
    // The one search this call ran is the new run's first, not the old run's reserved one repeated.
    expect(fake.searches).toBe(1);
    expect((await loadSettings()).agentRuns[0].searches).toHaveLength(1);
  });

  it("sends the scheduled run's message when Run now finishes it (#11)", async () => {
    const { emit } = await import("@/lib/notifications/notify");
    await runAgentStep({ manual: false }, context(), now);
    vi.mocked(emit).mockClear();
    await stepToEnd(now, true);
    expect(emit).toHaveBeenCalledExactlyOnceWith("agent.run.finished", expect.anything());
  });

  it("searches with the settings the run started with: a change mid-run doesn't reach its later steps (#11)", async () => {
    await runAgentStep({ manual: false }, context(), now);
    fake.portals = [{ id: "JSEARCH", host: "rapidapi" }];
    await stepToEnd();
    expect(fake.hosts).toEqual(["openwebninja", "openwebninja"]);
  });

  it("a search cut off mid-way asks only the portals that haven't answered (#11)", async () => {
    fake.portals = [
      { id: "JSEARCH", host: "openwebninja" },
      { id: "ADZUNA", host: "adzuna" },
    ];
    const search = await prisma().agentSearch.findFirstOrThrow({ where: { name: "My search" } });
    const waiting = { found: 0, next: null, message: null };
    const kept = await prisma().postingSearch.create({
      data: {
        query,
        portals: [
          { id: "JSEARCH", status: "done", ...waiting },
          { id: "ADZUNA", status: "waiting", ...waiting },
        ],
        found: 0,
        agentSearchId: search.id,
        agentSearchName: search.name,
      },
      select: { id: true },
    });
    const plan = [{ searchId: search.id, portals: ["JSEARCH", "ADZUNA"] }];
    await reserveRun(now, false, ["JSEARCH", "ADZUNA"], "UTC", plan, await snapshotJobSearch());
    await updateRun(now.toISOString(), (run) => ({ ...run, pendingSearch: { id: kept.id, answered: ["JSEARCH"] } }));
    await runAgentStep({ manual: false }, context(), now);
    expect(fake.asked).toEqual(["ADZUNA"]);
    const [run] = (await loadSettings()).agentRuns;
    expect(run.searches?.[0]).toMatchObject({ searchName: "My search", postingSearchId: kept.id });
  });

  it("a finish that crashed while starting drafts doesn't start any of them again on resume (#11)", async () => {
    fake.fit = "high";
    await saveSettings({ agentAutoDraft: true, agentMaxDrafts: 2 });
    vi.mocked(startJob).mockResolvedValueOnce("draft-1").mockRejectedValueOnce(new Error("process ended"));
    let crashed = false;
    for (let attempt = 0; attempt < 20 && !crashed; attempt++) {
      try {
        if (!(await runAgentStep({ manual: false }, context(), now)).more) break;
      } catch {
        crashed = true;
      }
    }
    expect(crashed).toBe(true);
    const draftsStarted = () => vi.mocked(startJob).mock.calls.filter(([definition]) => definition.type === "agent-draft").map(([, input]) => (input as { candidateId: string }).candidateId);
    const begun = draftsStarted();
    expect(begun).toHaveLength(2);
    // The finish runs again: neither draft is started again, not the one begun nor the one whose start crashed.
    await stepToEnd();
    expect(draftsStarted()).toEqual(begun);
  });
});

describe("the schedule and the job over several calls (#11)", () => {
  it("resumes an open run at the next schedule call, whatever the hour, and queues the next step", async () => {
    await runAgentStep({ manual: false }, context(), now);
    vi.mocked(startJob).mockClear();
    expect(await startDueRun(new Date("2026-10-20T03:00:00Z"))).toBe("next-job");
    expect(startJob).toHaveBeenCalledWith(expect.objectContaining({ type: "agent-scan" }), { manual: false }, { key: "agent" });
  });

  it("a job takes one step per call and queues no next step, so no call runs two (#11)", async () => {
    vi.mocked(startJob).mockClear();
    const first = await agentScanJob.run({ manual: false }, context());
    expect(first.more).toBe(true);
    expect(startJob).not.toHaveBeenCalled();
    expect(fake.searches).toBe(1);
    // The next call, from the schedule or Run now, takes the next step.
    await agentScanJob.run({ manual: false }, context());
    expect(fake.searches).toBe(2);
    expect(startJob).not.toHaveBeenCalled();
  });
});
