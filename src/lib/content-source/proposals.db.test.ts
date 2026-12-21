import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { PortfolioEntryKind } from "@/generated/prisma/enums";
import { CONTENT_SOURCE_TOKEN, encryptSecret } from "@/lib/secrets";
import { saveSettings } from "@/lib/settings-data";
import { FakeGitHub } from "@/test/fake-github";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { loadGitHubContentAdapter } from "./load";
import { loadProposalView, pushProposals, reconcileProposals, ROLLING_BRANCH } from "./proposals";
import { syncFromPortfolio } from "./sync";

// Proposed changes (#24) with GitHub faked at its HTTP boundary (src/test/fake-github.ts).
// Edits go through the same watched client the app uses, so the seam that notices them is part of the test.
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
// The job that pushes in the background is covered in proposal-job.db.test.ts; here pushes are run by hand.
vi.mock("./proposal-job", () => ({ queueProposalPush: vi.fn(async () => {}) }));
vi.mock("@/lib/log", () => ({ logServerError: vi.fn(), logServerWarning: vi.fn() }));

const prisma = () => db.client!;

const SAMPLE: Record<string, string> = {
  "content/technologies/typescript.json": JSON.stringify({ name: "TypeScript", group: "Languages" }, null, 2),
  "content/experience/acme.md": [
    "---",
    "role: Senior Engineer",
    "company: Acme Corp",
    "location: Berlin",
    "startDate: Jan 2022",
    "endDate: Present",
    "technologies: [typescript]",
    "featured: true",
    "---",
    "",
    "Built things that matter:",
    "",
    "- Built the sync engine",
    "- Reduced CI time by 50%",
    "",
  ].join("\n"),
  "content/projects/dossier-air.md": ["---", "name: Dossier Air", "startDate: Summer 2021", "endDate: 2022-03", "---", "", "- Serverless resume builder", ""].join("\n"),
  "content/education/state-u.md": ["---", "degree: BSc Computer Science", "school: State University", "startDate: 2016", "endDate: 2020", "---", "", "Honors graduate", ""].join("\n"),
};

let gh: FakeGitHub;

const adapter = async () => {
  const loaded = await loadGitHubContentAdapter(prisma());
  if (!loaded.ok) throw new Error(loaded.error);
  return loaded.adapter;
};
const sync = async () => syncFromPortfolio(await adapter());
/** Notices the edits made so far, as the background job does, then sends them. */
const send = async () => {
  await reconcileProposals(prisma());
  return pushProposals(await adapter(), prisma());
};
const entryFor = (kind: PortfolioEntryKind) => prisma().portfolioEntry.findFirstOrThrow({ where: { profileId: TEST_PROFILE_ID, kind } });
const rolling = () => gh.files(ROLLING_BRANCH);

beforeEach(async () => {
  await resetDatabase(prisma());
  gh = new FakeGitHub(SAMPLE);
  vi.spyOn(globalThis, "fetch").mockImplementation(gh.fetch);
  await saveSettings({
    contentSource: "git",
    contentSourceRepo: "octocat/portfolio",
    contentSourceBranch: "main",
    contentSourcePath: "content",
    contentSourceTokenEnc: encryptSecret(CONTENT_SOURCE_TOKEN, "ghp_secret_test_token"),
  });
  await sync();
});
afterAll(() => prisma().$disconnect());

describe("Proposed changes go back as one rolling pull request (#24)", () => {
  it("marks an edited entry and commits its file to the rolling branch, opening a pull request", async () => {
    const experience = await prisma().experience.findFirstOrThrow();
    await prisma().experience.update({ where: { id: experience.id }, data: { role: "Staff Engineer" } });

    expect(await send()).toMatchObject({ status: "pushed" });

    expect((await entryFor(PortfolioEntryKind.EXPERIENCE)).proposal).toBe("EDITED");
    const file = rolling().get("content/experience/acme.md")!;
    expect(file).toContain("role: Staff Engineer");
    // What the Owner wrote and Dossier Air doesn't model stays, and so do the dates as they were written.
    expect(file).toContain("featured: true");
    expect(file).toContain("startDate: Jan 2022");
    expect(file).toContain("endDate: Present");
    expect(file).toContain("technologies: [typescript]");
    expect(file).toContain("Built things that matter:");
    // Files that weren't edited aren't touched.
    expect(rolling().get("content/projects/dossier-air.md")).toBe(SAMPLE["content/projects/dossier-air.md"]);
    expect(gh.openPulls()).toHaveLength(1);
    expect(gh.openPulls()[0]).toMatchObject({ head: ROLLING_BRANCH, base: "main" });

    const view = await loadProposalView(TEST_PROFILE_ID, prisma());
    expect(view?.marks[experience.id]).toBe("EDITED");
    expect(view?.pullRequest).toEqual({ number: 1, url: "https://github.com/octocat/portfolio/pull/1" });
  });

  it("keeps one pull request open and adds a commit to it for each later edit", async () => {
    const experience = await prisma().experience.findFirstOrThrow();
    await prisma().experience.update({ where: { id: experience.id }, data: { role: "Staff Engineer" } });
    await send();
    const project = await prisma().project.findFirstOrThrow();
    await prisma().project.update({ where: { id: project.id }, data: { link: "https://example.com/dossier" } });
    await send();

    expect(gh.pulls).toHaveLength(1);
    expect(gh.branchCommits(ROLLING_BRANCH)).toHaveLength(2);
    expect(rolling().get("content/projects/dossier-air.md")).toContain(`link: "https://example.com/dossier"`);
    expect(rolling().get("content/experience/acme.md")).toContain("role: Staff Engineer");
  });

  it("makes no commit when nothing changes that the content format has", async () => {
    await prisma().profile.update({ where: { id: TEST_PROFILE_ID }, data: { headline: "Staff Engineer", summary: "New summary" } });
    await prisma().language.create({ data: { name: "English", level: "NATIVE", sort: 0 } });
    await prisma().certification.create({ data: { profileId: TEST_PROFILE_ID, name: "AWS SAA", issuer: "Amazon", sort: 0 } });
    await prisma().publication.create({ data: { profileId: TEST_PROFILE_ID, citation: "Doe, J. (2024).", sort: 0 } });
    await prisma().reference.create({ data: { profileId: TEST_PROFILE_ID, name: "Alice", relation: "Manager", sort: 0 } });
    await prisma().customSection.create({ data: { profileId: TEST_PROFILE_ID, title: "Speaking", format: "ENTRIES", items: { create: [{ title: "JSConf" }] } } });
    // An edit that puts a field back as it was isn't a change either.
    const experience = await prisma().experience.findFirstOrThrow();
    await prisma().experience.update({ where: { id: experience.id }, data: { role: "Other" } });
    await prisma().experience.update({ where: { id: experience.id }, data: { role: "Senior Engineer" } });

    expect(await send()).toMatchObject({ status: "nothing" });

    expect(await prisma().portfolioEntry.count({ where: { proposal: { not: null } } })).toBe(0);
    expect(gh.requests.filter((request) => !request.startsWith("GET"))).toEqual([]);
    expect(await prisma().contentProposal.count()).toBe(0);
  });

  it("puts the file back on the branch when an edit is undone after it was sent", async () => {
    const experience = await prisma().experience.findFirstOrThrow();
    await prisma().experience.update({ where: { id: experience.id }, data: { role: "Staff Engineer" } });
    await send();
    await prisma().experience.update({ where: { id: experience.id }, data: { role: "Senior Engineer" } });
    await send();

    expect((await entryFor(PortfolioEntryKind.EXPERIENCE)).proposal).toBeNull();
    expect(rolling().get("content/experience/acme.md")).toBe(SAMPLE["content/experience/acme.md"]);
  });
});

describe("syncing while a pull request is open, merged or closed (#24)", () => {
  const editRole = async (role: string) => {
    const experience = await prisma().experience.findFirstOrThrow();
    await prisma().experience.update({ where: { id: experience.id }, data: { role } });
    return experience.id;
  };
  const role = async () => (await prisma().experience.findFirstOrThrow()).role;

  it("doesn't overwrite Proposed changes when the default branch changes while the pull request is open", async () => {
    await editRole("Staff Engineer");
    await send();
    gh.pushToDefault({
      "content/experience/acme.md": SAMPLE["content/experience/acme.md"].replace("Acme Corp", "Acme Inc"),
      "content/education/state-u.md": SAMPLE["content/education/state-u.md"].replace("Honors graduate", "First class honours"),
    });

    const result = await sync();

    expect(result.changed).toBe(true);
    expect(await role()).toBe("Staff Engineer");
    expect((await prisma().experience.findFirstOrThrow()).company).toBe("Acme Corp");
    expect((await entryFor(PortfolioEntryKind.EXPERIENCE)).proposal).toBe("EDITED");
    // Everything else follows the content as usual.
    expect((await prisma().education.findFirstOrThrow()).notes).toBe("First class honours");
  });

  it("keeps an edit made while the sync was reading the repository", async () => {
    gh.pushToDefault({ "content/experience/acme.md": SAMPLE["content/experience/acme.md"].replace("Berlin", "Munich") });
    gh.onRequest = async (method, path) => {
      if (path.includes("/git/blobs/") && gh.onRequest) {
        gh.onRequest = null;
        await editRole("Principal Engineer");
      }
    };

    await sync();

    expect(await role()).toBe("Principal Engineer");
    expect((await entryFor(PortfolioEntryKind.EXPERIENCE)).proposal).toBe("EDITED");
    expect((await prisma().experience.findFirstOrThrow()).location).toBe("Berlin");
  });

  it("clears the marks on the next sync once the pull request is merged", async () => {
    await editRole("Staff Engineer");
    await send();
    gh.merge(1);

    await sync();

    expect((await entryFor(PortfolioEntryKind.EXPERIENCE)).proposal).toBeNull();
    expect(await role()).toBe("Staff Engineer");
    expect((await prisma().contentProposal.findFirstOrThrow()).prNumber).toBeNull();
    expect((await loadProposalView(TEST_PROFILE_ID, prisma()))?.pullRequest).toBeNull();
    // What was merged is the content now: an edit after that is measured from it.
    await editRole("Principal Engineer");
    await reconcileProposals(prisma());
    expect((await entryFor(PortfolioEntryKind.EXPERIENCE)).proposal).toBe("EDITED");
  });

  it("reverts to the content and clears the marks on the next sync once the pull request is closed without merging", async () => {
    await editRole("Staff Engineer");
    await send();
    gh.close(1);

    await sync();

    expect(await role()).toBe("Senior Engineer");
    expect((await entryFor(PortfolioEntryKind.EXPERIENCE)).proposal).toBeNull();
    expect((await loadProposalView(TEST_PROFILE_ID, prisma()))?.marks).toEqual({});
  });

  it("starts a fresh branch from the default branch and a new pull request for the next edit after a close", async () => {
    await editRole("Staff Engineer");
    await send();
    gh.close(1);
    await sync();
    gh.pushToDefault({ "content/education/state-u.md": SAMPLE["content/education/state-u.md"].replace("Honors graduate", "Cum laude") });
    await sync();

    const project = await prisma().project.findFirstOrThrow();
    await prisma().project.update({ where: { id: project.id }, data: { name: "Dossier Air 2" } });
    await send();

    expect(gh.pulls.map((pull) => [pull.number, pull.state])).toEqual([[1, "closed"], [2, "open"]]);
    expect(gh.branchCommits(ROLLING_BRANCH)).toHaveLength(1);
    // Nothing of the rejected commit, and the default branch's newest content, is on it.
    expect(rolling().get("content/experience/acme.md")).toBe(SAMPLE["content/experience/acme.md"]);
    expect(rolling().get("content/education/state-u.md")).toContain("Cum laude");
    expect(rolling().get("content/projects/dossier-air.md")).toContain("name: Dossier Air 2");
  });

  it("notices a closed pull request when sending, so the next edit doesn't add to it", async () => {
    await editRole("Staff Engineer");
    await send();
    gh.close(1);
    const project = await prisma().project.findFirstOrThrow();
    await prisma().project.update({ where: { id: project.id }, data: { name: "Dossier Air 2" } });

    await send();

    // The rejected edit went back to the content; the newer one is proposed again, in a pull request of its own.
    expect(await role()).toBe("Senior Engineer");
    expect(gh.pulls.map((pull) => [pull.number, pull.state])).toEqual([[1, "closed"], [2, "open"]]);
    expect(rolling().get("content/experience/acme.md")).toBe(SAMPLE["content/experience/acme.md"]);
    expect(rolling().get("content/projects/dossier-air.md")).toContain("name: Dossier Air 2");
  });

  it("keeps an edit that wasn't in the pull request when it's merged", async () => {
    await editRole("Staff Engineer");
    await send();
    gh.merge(1);
    await editRole("Principal Engineer");

    await sync();

    expect(await role()).toBe("Principal Engineer");
    expect((await entryFor(PortfolioEntryKind.EXPERIENCE)).proposal).toBe("EDITED");
    await send();
    expect(gh.pulls.map((pull) => [pull.number, pull.state])).toEqual([[1, "closed"], [2, "open"]]);
    expect(rolling().get("content/experience/acme.md")).toContain("role: Principal Engineer");
  });
});
