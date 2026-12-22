import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { PortfolioEntryKind } from "@/generated/prisma/enums";
import { CONTENT_SOURCE_TOKEN, encryptSecret } from "@/lib/secrets";
import { saveSettings } from "@/lib/settings-data";
import { FakeGitHub } from "@/test/fake-github";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { loadGitHubContentAdapter } from "./load";
import { loadProposalView, pushProposals, reconcileProposals, ROLLING_BRANCH } from "./proposals";
import { syncFromPortfolio } from "./sync";

// Proposed changes (#24), the cases a review found: a pull request that ends while a push is under way,
// a technology deleted while one is open, entries synced before Proposed changes existed, and what the
// editor shows before the background job has looked. GitHub is faked at its HTTP boundary.
const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  const { watchProfileWrites } = await import("@/lib/public-resume/watch-writes");
  db.client = watchProfileWrites(createTestClient());
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32), DOSSIER_GITHUB_TEST_BASE_URL: "https://api.github.test" } }));
vi.mock("@/lib/public-resume/latest", () => ({ renderLatestResume: vi.fn(async () => {}), removeLatestResume: vi.fn(async () => {}) }));
vi.mock("@/lib/public-resume/queue", () => ({ onProfileWrite: vi.fn(async () => {}) }));
vi.mock("@/lib/public-resume/webhook-job", () => ({ onPublicProfileChanged: vi.fn(async () => {}) }));
vi.mock("./proposal-job", () => ({ queueProposalPush: vi.fn(async () => {}) }));
vi.mock("@/lib/log", () => ({ logServerError: vi.fn(), logServerWarning: vi.fn() }));

const prisma = () => db.client!;

const SAMPLE: Record<string, string> = {
  "content/technologies/typescript.json": JSON.stringify({ name: "TypeScript", group: "Languages" }, null, 2),
  "content/experience/acme.md": [
    "---",
    "role: Senior Engineer",
    "company: Acme Corp",
    "startDate: Jan 2022",
    "endDate: Present",
    "technologies: [typescript]",
    "---",
    "",
    "- Built the sync engine",
    "",
  ].join("\n"),
  "content/projects/dossier-air.md": ["---", "name: Dossier Air", "startDate: Summer 2021", "endDate: 2022-03", "technologies: [TypeScript]", "---", "", "- Serverless resume builder", ""].join("\n"),
  "content/education/state-u.md": ["---", "degree: BSc Computer Science", "school: State University", "startDate: 2016", "endDate: 2020", "---", "", "Honors graduate", ""].join("\n"),
  "content/achievements/award.md": ["---", "title: Best Paper", "subtitle: ICSE", "---", "", "Won it", ""].join("\n"),
};

let gh: FakeGitHub;

const adapter = async () => {
  const loaded = await loadGitHubContentAdapter(prisma());
  if (!loaded.ok) throw new Error(loaded.error);
  return loaded.adapter;
};
const sync = async () => syncFromPortfolio(await adapter());
const send = async () => {
  await reconcileProposals(prisma());
  return pushProposals(await adapter(), prisma());
};
const entryFor = (kind: PortfolioEntryKind) => prisma().portfolioEntry.findFirstOrThrow({ where: { profileId: TEST_PROFILE_ID, kind } });
const rolling = () => gh.files(ROLLING_BRANCH);
const editRole = async (role: string) => {
  const experience = await prisma().experience.findFirstOrThrow();
  await prisma().experience.update({ where: { id: experience.id }, data: { role } });
};
const editProject = async (name: string) => {
  const project = await prisma().project.findFirstOrThrow();
  await prisma().project.update({ where: { id: project.id }, data: { name } });
};
const role = async () => (await prisma().experience.findFirstOrThrow()).role;
const pulls = () => gh.pulls.map((pull) => [pull.number, pull.state, pull.merged] as const);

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

describe("a pull request that ends while a push is under way (#24)", () => {
  /** Runs `act` once, when the push has got as far as `when` says. */
  const during = (when: (method: string, path: string, state: { committed: boolean }) => boolean, act: () => void) => {
    const state = { committed: false };
    let done = false;
    gh.onRequest = (method, path) => {
      if (method === "PATCH" && path.includes("/git/refs/heads/dossier-air")) state.committed = true;
      if (!done && when(method, path, state)) {
        done = true;
        act();
      }
    };
  };
  const beforeCommit = (method: string, path: string) => method === "POST" && path.endsWith("/git/commits");
  const afterCommit = (method: string, path: string, state: { committed: boolean }) => state.committed && method === "GET" && path.endsWith("/pulls/1");

  it.each([
    ["merged", () => gh.merge(1)],
    ["closed", () => gh.close(1)],
  ] as const)("keeps an edit when the pull request is %s after the push began but before its commit", async (_ended, end) => {
    await editRole("Staff Engineer");
    await send();
    await editRole("Principal Engineer");
    during(beforeCommit, end);

    await send();
    await sync();

    // The edit wasn't in the pull request that ended: it's still the Owner's, and proposed again in a new one.
    expect(await role()).toBe("Principal Engineer");
    expect((await entryFor(PortfolioEntryKind.EXPERIENCE)).proposal).toBe("EDITED");
    expect(pulls().map(([number, state]) => [number, state])).toEqual([[1, "closed"], [2, "open"]]);
    expect(rolling().get("content/experience/acme.md")).toContain("role: Principal Engineer");
  });

  it("keeps an edit, and opens no second pull request, when the merge came after its commit and so took it in", async () => {
    await editRole("Staff Engineer");
    await send();
    await editRole("Principal Engineer");
    during(afterCommit, () => gh.merge(1));

    await send();
    await sync();

    expect(await role()).toBe("Principal Engineer");
    expect(gh.files().get("content/experience/acme.md")).toContain("role: Principal Engineer");
    expect((await entryFor(PortfolioEntryKind.EXPERIENCE)).proposal).toBeNull();
    expect(pulls()).toEqual([[1, "closed", true]]);
  });

  it("keeps an edit when the pull request was closed after its commit, proposing it again in a new pull request", async () => {
    await editRole("Staff Engineer");
    await send();
    await editRole("Principal Engineer");
    during(afterCommit, () => gh.close(1));

    await send();
    await sync();

    expect(await role()).toBe("Principal Engineer");
    expect(pulls().map(([number, state]) => [number, state])).toEqual([[1, "closed"], [2, "open"]]);
  });
});

describe("pull requests that end in other ways (#24)", () => {
  it("clears the marks when the pull request was squash-merged: the default branch has the files, not the commits", async () => {
    await editRole("Staff Engineer");
    await send();
    gh.pushToDefault({ "content/experience/acme.md": rolling().get("content/experience/acme.md")! }, "Proposed changes (#1)");
    gh.pull(1).state = "closed";
    gh.pull(1).merged = true;

    await sync();

    expect(await role()).toBe("Staff Engineer");
    expect((await entryFor(PortfolioEntryKind.EXPERIENCE)).proposal).toBeNull();
  });

  it("takes what was fixed by hand in the pull request before it was merged", async () => {
    await editRole("Staff Engineer");
    await send();
    gh.pushToBranch(ROLLING_BRANCH, { "content/experience/acme.md": `${rolling().get("content/experience/acme.md")}- Added on GitHub\n` });
    gh.merge(1);

    await sync();

    const experience = await prisma().experience.findFirstOrThrow();
    expect(experience.role).toBe("Staff Engineer");
    expect(experience.bullets).toContain("Added on GitHub");
    expect((await entryFor(PortfolioEntryKind.EXPERIENCE)).proposal).toBeNull();
  });

  it("starts again when the rolling branch was deleted, which closes its pull request", async () => {
    await editRole("Staff Engineer");
    await send();
    gh.branches.delete(ROLLING_BRANCH);
    gh.close(1);
    await editProject("Dossier Air 2");

    await send();

    expect(await role()).toBe("Senior Engineer");
    expect(pulls().map(([number, state]) => [number, state])).toEqual([[1, "closed"], [2, "open"]]);
    expect(rolling().get("content/projects/dossier-air.md")).toContain("name: Dossier Air 2");
    expect(rolling().get("content/experience/acme.md")).toBe(SAMPLE["content/experience/acme.md"]);
  });

  it.each([
    ["merged", () => gh.merge(1), "Staff Engineer"],
    ["closed", () => gh.close(1), "Senior Engineer"],
  ] as const)("keeps an edit whose push failed when the earlier pull request is then %s", async (_ended, end, roleAfter) => {
    await editRole("Staff Engineer");
    await send();
    await editProject("Dossier Air 2");
    gh.fail = (method, path) => (method === "POST" && path.endsWith("/git/commits") ? { status: 500, body: {} } : null);
    expect(await send()).toMatchObject({ status: "failed" });
    gh.fail = null;
    end();

    await sync();
    await send();

    expect(await role()).toBe(roleAfter);
    expect((await prisma().project.findFirstOrThrow()).name).toBe("Dossier Air 2");
    expect(pulls().map(([number, state]) => [number, state])).toEqual([[1, "closed"], [2, "open"]]);
    expect(rolling().get("content/projects/dossier-air.md")).toContain("name: Dossier Air 2");
  });
});

describe("what a sync does with entries a Proposed change removed (#24)", () => {
  it("doesn't fail when a technology deleted as a Proposed change is listed by a file that changes on the default branch", async () => {
    const skill = await prisma().skill.findFirstOrThrow();
    await prisma().skill.delete({ where: { id: skill.id } });
    await send();
    expect(rolling().has("content/technologies/typescript.json")).toBe(false);
    // A new role that lists the technology: it has no row to link to any more.
    gh.pushToDefault({ "content/experience/globex.md": ["---", "role: Engineer", "company: Globex", "technologies: [typescript]", "---", "", "- Built things", ""].join("\n") });

    await sync();

    expect(await prisma().experience.count({ where: { company: "Globex" } })).toBe(1);
    expect(await prisma().skill.count()).toBe(0);
    expect((await entryFor(PortfolioEntryKind.TECHNOLOGY)).proposal).toBe("DELETED");
  });

  it("doesn't fail when an experience, project, education entry and achievement deleted as Proposed changes change upstream", async () => {
    await prisma().experience.deleteMany();
    await prisma().project.deleteMany();
    await prisma().education.deleteMany();
    await prisma().customItem.deleteMany();
    await send();
    gh.pushToDefault({
      "content/experience/acme.md": SAMPLE["content/experience/acme.md"].replace("Acme Corp", "Acme Inc"),
      "content/projects/dossier-air.md": SAMPLE["content/projects/dossier-air.md"].replace("Dossier Air", "Dossier Air 3"),
      "content/education/state-u.md": SAMPLE["content/education/state-u.md"].replace("Honors", "First class"),
      "content/achievements/award.md": SAMPLE["content/achievements/award.md"].replace("Won it", "Won it twice"),
    });

    await sync();

    expect(await prisma().experience.count()).toBe(0);
    expect(await prisma().project.count()).toBe(0);
    expect(await prisma().education.count()).toBe(0);
    expect(await prisma().customItem.count()).toBe(0);
  });
});

describe("entries synced before Proposed changes existed (#24)", () => {
  /** What an installation has after upgrading: entries with the file's sha, and nothing about what they read as. */
  const asBeforeTheUpgrade = () => prisma().portfolioEntry.updateMany({ data: { baseline: null, original: null } });

  it("works out what the file said, so a sync derives the same baseline it stores itself", async () => {
    const stored = new Map((await prisma().portfolioEntry.findMany()).map((entry) => [entry.path, entry.baseline]));
    await asBeforeTheUpgrade();

    await sync();

    for (const entry of await prisma().portfolioEntry.findMany()) {
      expect(entry.baseline, entry.path).toBe(stored.get(entry.path));
      expect(entry.proposal, entry.path).toBeNull();
    }
  });

  it("keeps an edit made before the first sync after the upgrade, and marks it", async () => {
    await asBeforeTheUpgrade();
    await editRole("Staff Engineer");

    await sync();

    expect(await role()).toBe("Staff Engineer");
    expect((await entryFor(PortfolioEntryKind.EXPERIENCE)).proposal).toBe("EDITED");
  });

  it("sends an edit made after the upgrade, before any sync, without waiting for one", async () => {
    await asBeforeTheUpgrade();
    await editRole("Staff Engineer");

    expect(await send()).toMatchObject({ status: "pushed" });

    expect(rolling().get("content/experience/acme.md")).toContain("role: Staff Engineer");
    expect(rolling().get("content/projects/dossier-air.md")).toBe(SAMPLE["content/projects/dossier-air.md"]);
    expect((await entryFor(PortfolioEntryKind.EXPERIENCE)).proposal).toBe("EDITED");
  });
});

describe("the Public profile changes (#24)", () => {
  it("forgets the old profile's marks and round when another profile becomes the Public profile", async () => {
    await editRole("Staff Engineer");
    await send();
    const other = await prisma().profile.create({ data: { name: "Other", sort: 5 } });
    const { changePublicResume } = await import("@/lib/public-resume/settings");

    await changePublicResume({ profileId: other.id });

    expect(await prisma().contentProposal.count()).toBe(0);
    expect(await prisma().portfolioEntry.count({ where: { OR: [{ proposal: { not: null } }, { pushedHash: { not: null } }] } })).toBe(0);
  });

  it("keeps them when the setting changes but the Public profile is the same", async () => {
    await editRole("Staff Engineer");
    await send();
    const { changePublicResume } = await import("@/lib/public-resume/settings");

    await changePublicResume({ profileId: TEST_PROFILE_ID });

    expect(await prisma().contentProposal.count()).toBe(1);
    expect((await entryFor(PortfolioEntryKind.EXPERIENCE)).proposal).toBe("EDITED");
  });

  it("leaves nothing behind when the Public profile is deleted", async () => {
    await editRole("Staff Engineer");
    await send();
    const other = await prisma().profile.create({ data: { name: "Other", sort: 5 } });
    const { deleteProfile } = await import("@/lib/profiles");

    expect(await deleteProfile(TEST_PROFILE_ID, prisma())).toBe("deleted");

    expect(await prisma().contentProposal.count()).toBe(0);
    expect(await prisma().portfolioEntry.count()).toBe(0);
    expect(other.id).not.toBe(TEST_PROFILE_ID);
  });
});

describe("what the editor shows (#24)", () => {
  it("marks an edit before the background job has looked at it, and counts skills and achievements", async () => {
    await editRole("Staff Engineer");
    const skill = await prisma().skill.findFirstOrThrow();
    await prisma().skill.update({ where: { id: skill.id }, data: { group: "Programming" } });
    const item = await prisma().customItem.findFirstOrThrow();
    await prisma().customItem.update({ where: { id: item.id }, data: { subtitle: "ICSE 2026" } });
    const experience = await prisma().experience.findFirstOrThrow();

    const view = await loadProposalView(TEST_PROFILE_ID, prisma());

    expect(await prisma().portfolioEntry.count({ where: { proposal: { not: null } } })).toBe(0);
    expect(view?.counts).toEqual({ added: 0, edited: 3, deleted: 0 });
    expect(view?.marks[experience.id]).toBe("EDITED");
    expect(view?.marks[skill.id]).toBe("EDITED");
    expect(view?.marks[item.id]).toBe("EDITED");
  });

  it("marks a row deleted since, before the background job has looked at it", async () => {
    const project = await prisma().project.findFirstOrThrow();
    await prisma().project.delete({ where: { id: project.id } });

    const view = await loadProposalView(TEST_PROFILE_ID, prisma());

    expect(view?.counts.deleted).toBe(1);
    expect(view?.marks[project.id]).toBe("DELETED");
  });
});
