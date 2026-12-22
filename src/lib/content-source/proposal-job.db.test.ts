import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CONTENT_SOURCE_TOKEN, encryptSecret } from "@/lib/secrets";
import { STALLED_AFTER_MS } from "@/lib/jobs/runner";
import { logServerError } from "@/lib/log";
import { saveSettings } from "@/lib/settings-data";
import { FakeGitHub } from "@/test/fake-github";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { loadGitHubContentAdapter } from "./load";
import { proposalTiming } from "./proposal-job";
import { sendDueProposals } from "./proposal-schedule";
import { loadProposalView, ROLLING_BRANCH } from "./proposals";
import { syncFromPortfolio } from "./sync";

// The background job that sends Proposed changes (#24, ADR-0006): edits made through the watched client
// queue it, and it runs on its own, so the tests wait for what it does.
const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  const { watchProfileWrites } = await import("@/lib/public-resume/watch-writes");
  db.client = watchProfileWrites(createTestClient());
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32), DOSSIER_GITHUB_TEST_BASE_URL: "https://api.github.test" } }));
vi.mock("@/lib/public-resume/latest", () => ({ renderLatestResume: vi.fn(async () => {}) }));
vi.mock("@/lib/public-resume/queue", () => ({ onProfileWrite: vi.fn(async () => {}) }));
vi.mock("@/lib/public-resume/webhook-job", () => ({ onPublicProfileChanged: vi.fn(async () => {}) }));
// The jobs a test started, so it can wait for them: one left running deadlocks with the next test emptying the tables (#79).
const jobs = vi.hoisted(() => new Set<Promise<void>>());
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (work: () => Promise<void>) => {
    const job = work().finally(() => jobs.delete(job));
    jobs.add(job);
  },
}));
vi.mock("@/lib/log", () => ({ logServerError: vi.fn(), logServerWarning: vi.fn() }));

const prisma = () => db.client!;
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 15_000, interval: 25 });

const FILES = {
  "content/experience/acme.md": "---\nrole: Senior Engineer\ncompany: Acme Corp\n---\n\n- Built things\n",
  "content/projects/dossier-air.md": "---\nname: Dossier Air\n---\n\n- Resume builder\n",
};

let gh: FakeGitHub;
/** Lets a request that a test keeps waiting go through, so its job can finish. */
let letGitHubAnswer = () => {};

beforeEach(async () => {
  await resetDatabase(prisma());
  proposalTiming.ms = 40;
  gh = new FakeGitHub(FILES);
  vi.spyOn(globalThis, "fetch").mockImplementation(gh.fetch);
  await saveSettings({
    contentSource: "git",
    contentSourceRepo: "octocat/portfolio",
    contentSourceBranch: "main",
    contentSourcePath: "content",
    contentSourceTokenEnc: encryptSecret(CONTENT_SOURCE_TOKEN, "ghp_secret_test_token"),
  });
  const loaded = await loadGitHubContentAdapter(prisma());
  if (!loaded.ok) throw new Error(loaded.error);
  await syncFromPortfolio(loaded.adapter);
});
afterEach(async () => {
  letGitHubAnswer();
  while (jobs.size > 0) await Promise.all(jobs);
});
afterAll(() => prisma().$disconnect());

describe("sending Proposed changes in the background (#24)", () => {
  it("counts an edit at once and sends it after, without the edit waiting for GitHub", async () => {
    const experience = await prisma().experience.findFirstOrThrow();
    // GitHub doesn't answer while the test looks, and the edit still goes through.
    const answer = new Promise<void>((resolve) => (letGitHubAnswer = resolve));
    gh.onRequest = () => answer;

    await prisma().experience.update({ where: { id: experience.id }, data: { role: "Staff Engineer" } });

    expect((await prisma().experience.findFirstOrThrow()).role).toBe("Staff Engineer");
    expect(gh.pulls).toHaveLength(0);
    // The mark doesn't wait for GitHub either.
    await until(async () => expect((await loadProposalView(TEST_PROFILE_ID, prisma()))?.marks[experience.id]).toBe("EDITED"));
  });

  it("sends a burst of edits as one commit in one pull request", async () => {
    const experience = await prisma().experience.findFirstOrThrow();
    const project = await prisma().project.findFirstOrThrow();
    await prisma().experience.update({ where: { id: experience.id }, data: { role: "Staff Engineer" } });
    await prisma().experience.update({ where: { id: experience.id }, data: { location: "Berlin" } });
    await prisma().project.update({ where: { id: project.id }, data: { link: "https://example.com" } });

    await until(() => expect(gh.pulls).toHaveLength(1));
    await until(() => expect(gh.files(ROLLING_BRANCH).get("content/projects/dossier-air.md")).toContain("link:"));

    expect(gh.files(ROLLING_BRANCH).get("content/experience/acme.md")).toContain("location: Berlin");
    expect(gh.files(ROLLING_BRANCH).get("content/experience/acme.md")).toContain("role: Staff Engineer");
    expect(gh.pulls).toHaveLength(1);
  });

  it("keeps the edit and shows the error when GitHub fails, then sends it with the next edit", async () => {
    const experience = await prisma().experience.findFirstOrThrow();
    gh.fail = () => ({ status: 500, body: {} });
    await prisma().experience.update({ where: { id: experience.id }, data: { role: "Staff Engineer" } });

    await until(async () => expect((await loadProposalView(TEST_PROFILE_ID, prisma()))?.error).toMatch(/GitHub returned an error/));
    expect((await prisma().experience.findFirstOrThrow()).role).toBe("Staff Engineer");
    expect(await prisma().job.count({ where: { type: "push-proposed-changes", status: "FAILED" } })).toBe(0);

    gh.fail = null;
    await prisma().project.update({ where: { id: (await prisma().project.findFirstOrThrow()).id }, data: { link: "https://example.com" } });
    await until(() => expect(gh.pulls).toHaveLength(1));
    await until(() => expect(gh.files(ROLLING_BRANCH).get("content/experience/acme.md")).toContain("role: Staff Engineer"));
    // Cleared once the push has recorded what it sent, a moment after GitHub has it.
    await until(async () => expect((await loadProposalView(TEST_PROFILE_ID, prisma()))?.error).toBeNull());
  });

  it("takes the error back once GitHub answers again, even with nothing left to send", async () => {
    const experience = await prisma().experience.findFirstOrThrow();
    await prisma().experience.update({ where: { id: experience.id }, data: { role: "Staff Engineer" } });
    await until(async () => expect((await loadProposalView(TEST_PROFILE_ID, prisma()))?.pullRequest).not.toBeNull());
    await until(async () => expect(await prisma().job.count({ where: { type: "push-proposed-changes", status: { in: ["QUEUED", "RUNNING"] } } })).toBe(0));
    gh.fail = () => ({ status: 500, body: {} });
    expect((await sendDueProposals()).status).toBe("failed");
    expect((await loadProposalView(TEST_PROFILE_ID, prisma()))?.error).toMatch(/GitHub returned an error/);

    gh.fail = null;
    expect((await sendDueProposals()).status).toBe("nothing");

    expect((await loadProposalView(TEST_PROFILE_ID, prisma()))?.error).toBeNull();
  });
});

describe("jobs that never finished (#24)", () => {
  const stale = (id: string) => prisma().$executeRaw`UPDATE "Job" SET "updatedAt" = ${new Date(Date.now() - STALLED_AFTER_MS - 1000)} WHERE id = ${id}`;

  it.each(["QUEUED", "RUNNING"] as const)("doesn't fold an edit into a %s job whose function died", async (status) => {
    const dead = await prisma().job.create({ data: { key: "content-proposals", type: "push-proposed-changes", input: {}, status } });
    await stale(dead.id);
    const experience = await prisma().experience.findFirstOrThrow();

    await prisma().experience.update({ where: { id: experience.id }, data: { role: "Staff Engineer" } });

    // The edit is sent by a job of its own.
    await until(() => expect(gh.pulls).toHaveLength(1));
    expect(await prisma().job.count({ where: { type: "push-proposed-changes" } })).toBe(2);
  });

  it("still folds an edit into a job that's running and moving", async () => {
    const live = await prisma().job.create({ data: { key: "content-proposals", type: "push-proposed-changes", input: {}, status: "QUEUED" } });
    const experience = await prisma().experience.findFirstOrThrow();

    await prisma().experience.update({ where: { id: experience.id }, data: { role: "Staff Engineer" } });

    expect(await prisma().job.count({ where: { type: "push-proposed-changes" } })).toBe(1);
    expect(live.id).toBeTruthy();
  });

  it("logs a failure to note an added entry, and the write still goes through", async () => {
    vi.spyOn(prisma().portfolioEntry, "create").mockRejectedValueOnce(new Error("database is busy"));

    const skill = await prisma().skill.create({ data: { profileId: TEST_PROFILE_ID, name: "Rust" } });

    expect(await prisma().skill.findUnique({ where: { id: skill.id } })).not.toBeNull();
    await until(() => expect(logServerError).toHaveBeenCalledWith(expect.stringMatching(/Proposed change/), expect.objectContaining({ message: "database is busy" })));
  });
});
