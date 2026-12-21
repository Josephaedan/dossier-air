import { createHash } from "node:crypto";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { loadSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { GitHubContentAdapter } from "./github";
import { exportPortfolioFiles, syncFromPortfolio } from "./sync";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));

const renderLatestResumeMock = vi.hoisted(() => vi.fn(async () => {}));
const logServerErrorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/public-resume/latest", () => ({ renderLatestResume: renderLatestResumeMock }));
vi.mock("@/lib/log", () => ({ logServerError: logServerErrorMock }));

const prisma = () => db.client!;

/** In-memory fake GitHub REST API server at the `fetch` HTTP boundary. */
function createFakeGitHub(initialFiles: Record<string, string>) {
  const files = new Map<string, string>(Object.entries(initialFiles));
  const commits: { message: string; tree: { path: string; content: string }[] }[] = [];
  const prs: { number: number; title: string; body: string; head: string; base: string; html_url: string }[] = [];

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const shaOf = (path: string) => createHash("sha1").update(path).digest("hex");

  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;

    if (method === "GET" && url.pathname.endsWith("/git/trees/main")) {
      return json({
        tree: [...files.keys()].map((path) => ({ path, type: "blob", sha: shaOf(path) })),
      });
    }
    if (method === "GET" && url.pathname.includes("/git/blobs/")) {
      const sha = url.pathname.split("/git/blobs/")[1];
      const match = [...files.entries()].find(([path]) => shaOf(path) === sha);
      if (!match) return json({ message: "Not Found" }, 404);
      return json({ content: Buffer.from(match[1], "utf8").toString("base64"), encoding: "base64" });
    }
    if (method === "GET" && url.pathname.includes("/git/ref/heads/")) {
      return json({ object: { sha: "base-commit-sha" } });
    }
    if (method === "GET" && url.pathname.endsWith("/git/commits/base-commit-sha")) {
      return json({ tree: { sha: "base-tree-sha" } });
    }
    if (method === "POST" && url.pathname.endsWith("/git/trees")) {
      const tree = body?.tree as { path: string; content: string }[];
      for (const entry of tree) files.set(entry.path, entry.content);
      return json({ sha: "new-tree-sha" }, 201);
    }
    if (method === "POST" && url.pathname.endsWith("/git/commits")) {
      commits.push({ message: String(body?.message ?? ""), tree: [] });
      return json({ sha: "new-commit-sha" }, 201);
    }
    if (method === "PATCH" && url.pathname.includes("/git/refs/heads/")) {
      return json({ object: { sha: "new-commit-sha" } });
    }
    if (method === "GET" && url.pathname.endsWith("/pulls")) {
      return json(prs);
    }
    if (method === "POST" && url.pathname.endsWith("/pulls")) {
      const pr = {
        number: prs.length + 1,
        title: String(body?.title ?? ""),
        body: String(body?.body ?? ""),
        head: String(body?.head ?? ""),
        base: String(body?.base ?? ""),
        html_url: `https://github.com/octocat/portfolio/pull/${prs.length + 1}`,
      };
      prs.push(pr);
      return json(pr, 201);
    }
    return json({ message: `Unhandled ${method} ${url.pathname}` }, 404);
  };

  const adapter = new GitHubContentAdapter({
    repo: "octocat/portfolio",
    branch: "main",
    contentPath: "content",
    token: "ghp_fake_token",
    apiBaseUrl: "https://api.github.test",
    fetch: fetchImpl,
  });

  return { files, commits, prs, adapter };
}

const SAMPLE_FILES: Record<string, string> = {
  "content/technologies/typescript.json": JSON.stringify(
    {
      name: "TypeScript",
      subtitle: "Typed JavaScript at scale",
      link: "https://www.typescriptlang.org",
      group: "Languages",
      icon: "ts",
    },
    null,
    2,
  ),
  "content/technologies/postgres.json": JSON.stringify(
    {
      name: "PostgreSQL",
      subtitle: "Relational database",
      link: "https://www.postgresql.org",
      group: "Data",
    },
    null,
    2,
  ),
  "content/experience/acme.md": [
    "---",
    "role: Senior Engineer",
    "company: Acme Corp",
    "location: Berlin",
    "descriptor: Developer tooling",
    "startDate: Jan 2022",
    "endDate: Present",
    "technologies: [typescript, postgres]",
    "featured: true",
    "---",
    "- Built the sync engine",
    "- Reduced CI time by 50%",
  ].join("\n"),
  "content/projects/dossier-air.md": [
    "---",
    "name: Dossier Air",
    "link: https://github.com/octocat/dossier-air",
    "startDate: Summer 2021",
    "endDate: 2022-03",
    "technologies: [typescript]",
    "---",
    "- Serverless resume builder",
  ].join("\n"),
  "content/education/state-u.md": [
    "---",
    "degree: BSc Computer Science",
    "school: State University",
    "startDate: 2016",
    "endDate: 2020",
    "---",
    "Honors graduate",
  ].join("\n"),
  "content/achievements/oss-award.md": [
    "---",
    "title: Open Source Award",
    "subtitle: Maintainers Summit",
    "date: Oct 2023",
    "link: https://example.com/award",
    "---",
    "- Recognized for tooling work",
  ].join("\n"),
};

beforeEach(async () => {
  await resetDatabase(prisma());
  renderLatestResumeMock.mockReset();
  renderLatestResumeMock.mockResolvedValue(undefined);
  logServerErrorMock.mockReset();
  await prisma().profile.update({
    where: { id: TEST_PROFILE_ID },
    data: { headline: "Original Headline", summary: "Original Summary" },
  });
  await prisma().language.create({ data: { name: "English", level: "NATIVE", sort: 0 } });
  await prisma().certification.create({ data: { profileId: TEST_PROFILE_ID, name: "AWS SAA", issuer: "Amazon", sort: 0 } });
  await prisma().publication.create({ data: { profileId: TEST_PROFILE_ID, citation: "Doe, J. (2024). Paper.", sort: 0 } });
  await prisma().reference.create({ data: { profileId: TEST_PROFILE_ID, name: "Alice", relation: "Manager", sort: 0 } });
  await prisma().customSection.create({
    data: {
      profileId: TEST_PROFILE_ID,
      title: "Speaking",
      format: "ENTRIES",
      items: { create: [{ title: "JSConf Talk", sort: 0 }] },
    },
  });
});
afterAll(() => prisma().$disconnect());

describe("syncFromPortfolio (#22)", () => {
  it("imports experiences, projects, education, achievements, and technologies linked as skills", async () => {
    const gh = createFakeGitHub(SAMPLE_FILES);
    const result = await syncFromPortfolio(gh.adapter);

    expect(result.counts).toEqual({
      experience: 1,
      projects: 1,
      education: 1,
      achievements: 1,
      technologies: 2,
    });
    expect(result.added).toBe(6);
    expect(result.updated).toBe(0);
    expect(result.removed).toBe(0);
    expect(result.warnings).toEqual([]);

    const skills = await prisma().skill.findMany({ where: { profileId: TEST_PROFILE_ID }, orderBy: { name: "asc" } });
    expect(skills.map((s) => ({ name: s.name, group: s.group }))).toEqual([
      { name: "PostgreSQL", group: "Data" },
      { name: "TypeScript", group: "Languages" },
    ]);

    const experiences = await prisma().experience.findMany({
      where: { profileId: TEST_PROFILE_ID },
      include: { skills: { include: { skill: true } } },
    });
    expect(experiences).toHaveLength(1);
    expect(experiences[0]).toMatchObject({
      role: "Senior Engineer",
      company: "Acme Corp",
      location: "Berlin",
      descriptor: "Developer tooling",
      startYear: 2022,
      startMonth: 1,
      endYear: null,
      endMonth: null,
      current: true,
      bullets: "Built the sync engine\nReduced CI time by 50%",
    });
    expect(experiences[0].skills.map((s) => s.skill.name).sort()).toEqual(["PostgreSQL", "TypeScript"]);

    const projects = await prisma().project.findMany({
      where: { profileId: TEST_PROFILE_ID },
      include: { skills: { include: { skill: true } } },
    });
    expect(projects[0]).toMatchObject({
      name: "Dossier Air",
      link: "https://github.com/octocat/dossier-air",
      startYear: 2021,
      startMonth: 6,
      endYear: 2022,
      endMonth: 3,
      current: false,
    });
    expect(projects[0].skills.map((s) => s.skill.name)).toEqual(["TypeScript"]);

    const educations = await prisma().education.findMany({ where: { profileId: TEST_PROFILE_ID } });
    expect(educations[0]).toMatchObject({
      degree: "BSc Computer Science",
      school: "State University",
      startYear: 2016,
      startMonth: null,
      endYear: 2020,
      endMonth: null,
      notes: "Honors graduate",
    });

    const achievements = await prisma().customSection.findFirstOrThrow({
      where: { profileId: TEST_PROFILE_ID, title: "Achievements" },
      include: { items: true },
    });
    expect(achievements.items[0]).toMatchObject({
      title: "Open Source Award",
      subtitle: "Maintainers Summit",
      startYear: 2023,
      startMonth: 10,
      link: "https://example.com/award",
      details: "Recognized for tooling work",
    });

    expect((await loadSettings()).contentSourceLastSyncedAt).not.toBeNull();
  });

  it("leaves Headline, Summary, and Dossier-only sections untouched", async () => {
    const gh = createFakeGitHub(SAMPLE_FILES);
    await syncFromPortfolio(gh.adapter);

    const profile = await prisma().profile.findUniqueOrThrow({ where: { id: TEST_PROFILE_ID } });
    expect(profile.headline).toBe("Original Headline");
    expect(profile.summary).toBe("Original Summary");
    expect(await prisma().language.findMany()).toHaveLength(1);
    expect(await prisma().certification.findMany({ where: { profileId: TEST_PROFILE_ID } })).toHaveLength(1);
    expect(await prisma().publication.findMany({ where: { profileId: TEST_PROFILE_ID } })).toHaveLength(1);
    expect(await prisma().reference.findMany({ where: { profileId: TEST_PROFILE_ID } })).toHaveLength(1);
    const speaking = await prisma().customSection.findFirstOrThrow({ where: { profileId: TEST_PROFILE_ID, title: "Speaking" }, include: { items: true } });
    expect(speaking.items.map((item) => item.title)).toEqual(["JSConf Talk"]);
  });

  it("matches entries by file path so re-syncing updates instead of duplicating even after renaming, and removes deleted files", async () => {
    const gh = createFakeGitHub(SAMPLE_FILES);
    await syncFromPortfolio(gh.adapter);

    const originalExp = await prisma().experience.findFirstOrThrow({ where: { profileId: TEST_PROFILE_ID } });

    // Rename the role & company while keeping the same file path, and delete one project.
    gh.files.set(
      "content/experience/acme.md",
      SAMPLE_FILES["content/experience/acme.md"]
        .replace("role: Senior Engineer", "role: Staff Engineer")
        .replace("company: Acme Corp", "company: Acme Holdings"),
    );
    gh.files.delete("content/projects/dossier-air.md");

    const second = await syncFromPortfolio(gh.adapter);
    expect(second.added).toBe(0);
    expect(second.updated).toBe(1);
    expect(second.removed).toBe(1);
    expect(second.changed).toBe(true);

    const experiences = await prisma().experience.findMany({ where: { profileId: TEST_PROFILE_ID } });
    expect(experiences).toHaveLength(1);
    expect(experiences[0].id).toBe(originalExp.id);
    expect(experiences[0].role).toBe("Staff Engineer");
    expect(experiences[0].company).toBe("Acme Holdings");
    expect(await prisma().project.count({ where: { profileId: TEST_PROFILE_ID } })).toBe(0);
  });

  it("round-trips free-text dates, technology subtitles/links, and extra keys back to GitHub", async () => {
    const gh = createFakeGitHub(SAMPLE_FILES);
    await syncFromPortfolio(gh.adapter);

    const exported = await exportPortfolioFiles(TEST_PROFILE_ID);
    expect(exported).toHaveLength(6);

    const byPath = new Map(exported.map((file) => [file.path, file.content]));
    const tech = JSON.parse(byPath.get("content/technologies/typescript.json")!);
    expect(tech).toEqual({
      name: "TypeScript",
      subtitle: "Typed JavaScript at scale",
      link: "https://www.typescriptlang.org",
      group: "Languages",
      icon: "ts",
    });

    const exp = byPath.get("content/experience/acme.md")!;
    expect(exp).toContain("startDate: Jan 2022");
    expect(exp).toContain("endDate: Present");
    expect(exp).toContain("featured: true");
    expect(exp).toContain("technologies: [typescript, postgres]");

    const proj = byPath.get("content/projects/dossier-air.md")!;
    expect(proj).toContain("startDate: Summer 2021");
    expect(proj).toContain("endDate: 2022-03");

    const ach = byPath.get("content/achievements/oss-award.md")!;
    expect(ach).toContain("date: Oct 2023");

    // Write back through the adapter into fake GitHub and confirm commit recorded.
    const written = await gh.adapter.writeContent(exported, { message: "Round-trip sync", branch: "dossier/proposals" });
    expect(written.sha).toBe("new-commit-sha");
    expect(gh.commits).toHaveLength(1);
    expect(gh.files.get("content/experience/acme.md")).toContain("startDate: Jan 2022");
    expect(JSON.parse(gh.files.get("content/technologies/typescript.json")!).subtitle).toBe("Typed JavaScript at scale");
  });

  it("keeps existing technology skill and links when its JSON file becomes malformed", async () => {
    const gh = createFakeGitHub(SAMPLE_FILES);
    await syncFromPortfolio(gh.adapter);

    // Corrupt typescript.json temporarily.
    gh.files.set("content/technologies/typescript.json", "{ broken json");
    const second = await syncFromPortfolio(gh.adapter);

    expect(second.warnings.some((w) => w.includes("typescript.json"))).toBe(true);
    expect(second.removed).toBe(0);
    const ts = await prisma().skill.findFirst({ where: { profileId: TEST_PROFILE_ID, name: "TypeScript" } });
    expect(ts).not.toBeNull();
    const exp = await prisma().experience.findFirstOrThrow({
      where: { profileId: TEST_PROFILE_ID },
      include: { skills: { include: { skill: true } } },
    });
    expect(exp.skills.map((s) => s.skill.name)).toContain("TypeScript");
  });

  it("preserves pre-existing Dossier skills when an adopting technology file is later removed", async () => {
    const existing = await prisma().skill.create({
      data: { profileId: TEST_PROFILE_ID, name: "TypeScript", group: "Old Group", sort: 9 },
    });
    const gh = createFakeGitHub(SAMPLE_FILES);
    await syncFromPortfolio(gh.adapter);

    const entry = await prisma().portfolioEntry.findUniqueOrThrow({
      where: { profileId_path: { profileId: TEST_PROFILE_ID, path: "content/technologies/typescript.json" } },
    });
    expect(entry.entryId).toBe(existing.id);

    gh.files.delete("content/technologies/typescript.json");
    await syncFromPortfolio(gh.adapter);

    expect(await prisma().skill.findUnique({ where: { id: existing.id } })).not.toBeNull();
    expect(
      await prisma().portfolioEntry.findUnique({
        where: { profileId_path: { profileId: TEST_PROFILE_ID, path: "content/technologies/typescript.json" } },
      }),
    ).toBeNull();
  });

  it("preserves a synced skill still linked to a non-portfolio experience when its file is deleted", async () => {
    const gh = createFakeGitHub(SAMPLE_FILES);
    await syncFromPortfolio(gh.adapter);

    const ts = await prisma().skill.findFirstOrThrow({ where: { profileId: TEST_PROFILE_ID, name: "TypeScript" } });
    await prisma().experience.create({
      data: {
        profileId: TEST_PROFILE_ID,
        role: "Dossier Role",
        company: "Dossier Inc",
        skills: { create: [{ skillId: ts.id }] },
      },
    });

    gh.files.delete("content/technologies/typescript.json");
    await syncFromPortfolio(gh.adapter);

    expect(await prisma().skill.findUnique({ where: { id: ts.id } })).not.toBeNull();
  });

  it("warns and skips duplicate case-insensitive technology names and rename collisions without crashing", async () => {
    const gh = createFakeGitHub({
      "content/technologies/ts-a.json": JSON.stringify({ name: "TypeScript", group: "Languages" }),
      "content/technologies/ts-b.json": JSON.stringify({ name: "typescript", group: "Other" }),
      "content/technologies/pg.json": JSON.stringify({ name: "PostgreSQL", group: "Data" }),
    });

    const first = await syncFromPortfolio(gh.adapter);
    expect(first.warnings.some((w) => w.includes("ts-b.json") || w.includes("ts-a.json"))).toBe(true);
    expect(await prisma().skill.count({ where: { profileId: TEST_PROFILE_ID } })).toBe(2);

    // Rename pg.json onto existing TypeScript name -> warn & skip without P2002 crash.
    gh.files.delete("content/technologies/ts-b.json");
    gh.files.set("content/technologies/pg.json", JSON.stringify({ name: "TypeScript", group: "Data" }));

    const second = await syncFromPortfolio(gh.adapter);
    expect(second.warnings.some((w) => w.includes("pg.json"))).toBe(true);
    expect(await prisma().skill.findFirst({ where: { profileId: TEST_PROFILE_ID, name: "PostgreSQL" } })).not.toBeNull();
  });

  it("does not merge synced achievements into a pre-existing Dossier-only Achievements custom section", async () => {
    const existingSection = await prisma().customSection.create({
      data: {
        profileId: TEST_PROFILE_ID,
        title: "Achievements",
        format: "ENTRIES",
        items: { create: [{ title: "Personal Milestone", sort: 0 }] },
      },
    });

    const gh = createFakeGitHub(SAMPLE_FILES);
    await syncFromPortfolio(gh.adapter);

    const sections = await prisma().customSection.findMany({
      where: { profileId: TEST_PROFILE_ID, title: "Achievements" },
      include: { items: true },
    });
    expect(sections).toHaveLength(2);
    const original = sections.find((s) => s.id === existingSection.id)!;
    const synced = sections.find((s) => s.id !== existingSection.id)!;
    expect(original.items.map((i) => i.title)).toEqual(["Personal Milestone"]);
    expect(synced.items.map((i) => i.title)).toEqual(["Open Source Award"]);

    // Subsequent sync reuses the synced Achievements section, not a third one.
    await syncFromPortfolio(gh.adapter);
    expect(await prisma().customSection.count({ where: { profileId: TEST_PROFILE_ID, title: "Achievements" } })).toBe(2);
  });

  it("syncs cleanly from a nested contentPath like apps/web/content", async () => {
    const nestedFiles = {
      "apps/web/content/experience/acme.md": SAMPLE_FILES["content/experience/acme.md"],
      "apps/web/content/archive/experience/old.md": "---\nrole: Old\ncompany: Legacy\n---\n",
    };
    const gh = createFakeGitHub(nestedFiles);
    const adapter = new GitHubContentAdapter({
      repo: "octocat/portfolio",
      branch: "main",
      contentPath: "apps/web/content",
      token: "ghp_fake_token",
      apiBaseUrl: "https://api.github.test",
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const method = init?.method ?? "GET";
        if (method === "GET" && url.pathname.endsWith("/git/trees/main")) {
          return new Response(
            JSON.stringify({
              tree: Object.keys(nestedFiles).map((path) => ({
                path,
                type: "blob",
                sha: createHash("sha1").update(path).digest("hex"),
              })),
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (method === "GET" && url.pathname.includes("/git/blobs/")) {
          const sha = url.pathname.split("/git/blobs/")[1];
          const match = Object.entries(nestedFiles).find(([path]) => createHash("sha1").update(path).digest("hex") === sha);
          if (!match) return new Response("Not found", { status: 404 });
          return new Response(
            JSON.stringify({ content: Buffer.from(match[1], "utf8").toString("base64"), encoding: "base64" }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("Not found", { status: 404 });
      },
    });
    expect(gh.files.size).toBe(2);
    const result = await syncFromPortfolio(adapter);
    expect(result.counts.experience).toBe(1);
    expect(await prisma().experience.count({ where: { profileId: TEST_PROFILE_ID } })).toBe(1);
  });

  it("throws ContentSourceError when configured publicProfileId no longer exists and respects options.db", async () => {
    await prisma().setting.create({ data: { key: "publicProfileId", value: "missing-profile-id" } });
    const gh = createFakeGitHub(SAMPLE_FILES);
    const { ContentSourceError } = await import("./adapter");

    await expect(syncFromPortfolio(gh.adapter, { db: prisma() })).rejects.toThrow(ContentSourceError);
    await expect(syncFromPortfolio(gh.adapter, { db: prisma() })).rejects.toThrow(/Public profile/i);
  });

  it("removes the empty synced Achievements section when all achievement files are deleted (#23)", async () => {
    const gh = createFakeGitHub(SAMPLE_FILES);
    await syncFromPortfolio(gh.adapter);
    expect(await prisma().customSection.count({ where: { profileId: TEST_PROFILE_ID, title: "Achievements" } })).toBe(1);

    gh.files.delete("content/achievements/oss-award.md");
    const result = await syncFromPortfolio(gh.adapter);
    expect(result.removed).toBe(1);
    expect(result.changed).toBe(true);
    expect(await prisma().customSection.count({ where: { profileId: TEST_PROFILE_ID, title: "Achievements" } })).toBe(0);
    // Dossier-only Speaking section stays untouched.
    expect(await prisma().customSection.count({ where: { profileId: TEST_PROFILE_ID, title: "Speaking" } })).toBe(1);
  });

  it("detects unchanged re-syncs as changed: false and skips renderLatestResume (#23)", async () => {
    await prisma().setting.create({ data: { key: "publicResume", value: "true" } });
    const gh = createFakeGitHub(SAMPLE_FILES);

    const first = await syncFromPortfolio(gh.adapter);
    expect(first.changed).toBe(true);
    expect(first.latestResumeRendered).toBe(true);
    expect(renderLatestResumeMock).toHaveBeenCalledTimes(1);

    renderLatestResumeMock.mockClear();
    const second = await syncFromPortfolio(gh.adapter);
    expect(second.added).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.removed).toBe(0);
    expect(second.changed).toBe(false);
    expect(second.latestResumeRendered).toBe(false);
    expect(renderLatestResumeMock).not.toHaveBeenCalled();

    // Changing only a linked technology triggers an update and re-render.
    gh.files.set(
      "content/experience/acme.md",
      SAMPLE_FILES["content/experience/acme.md"].replace("technologies: [typescript, postgres]", "technologies: [typescript]"),
    );
    const third = await syncFromPortfolio(gh.adapter);
    expect(third.updated).toBe(1);
    expect(third.changed).toBe(true);
    expect(third.latestResumeRendered).toBe(true);
    expect(renderLatestResumeMock).toHaveBeenCalledTimes(1);
  });

  it("does not render the Latest resume while Public resume is off (#23)", async () => {
    const gh = createFakeGitHub(SAMPLE_FILES);
    const result = await syncFromPortfolio(gh.adapter);
    expect(result.changed).toBe(true);
    expect(result.latestResumeRendered).toBe(false);
    expect(renderLatestResumeMock).not.toHaveBeenCalled();
  });

  it("keeps synced profile changes, logs, and warns when renderLatestResume fails (#23)", async () => {
    await prisma().setting.create({ data: { key: "publicResume", value: "true" } });
    renderLatestResumeMock.mockRejectedValueOnce(new Error("Chromium crashed"));

    const gh = createFakeGitHub(SAMPLE_FILES);
    const result = await syncFromPortfolio(gh.adapter);
    expect(result.added).toBe(6);
    expect(result.changed).toBe(true);
    expect(result.latestResumeRendered).toBe(false);
    expect(result.warnings.some((w) => /Latest resume/i.test(w))).toBe(true);
    expect(logServerErrorMock).toHaveBeenCalledTimes(1);
    expect(await prisma().experience.count({ where: { profileId: TEST_PROFILE_ID } })).toBe(1);
  });

  it("skips unparseable files and reports them in skippedFiles while valid files sync (#23)", async () => {
    const gh = createFakeGitHub({
      ...SAMPLE_FILES,
      "content/experience/bad.md": "---\nrole: Missing fence\ncompany: Oops",
      "content/projects/empty.md": "---\nlink: https://example.com\n---\n",
    });
    const result = await syncFromPortfolio(gh.adapter);
    expect(result.added).toBe(6);
    expect(result.skippedFiles.map((f) => f.path)).toEqual([
      "content/experience/bad.md",
      "content/projects/empty.md",
    ]);
    expect(result.warnings.some((w) => w.includes("content/experience/bad.md"))).toBe(true);
    expect(result.warnings.some((w) => w.includes("content/projects/empty.md"))).toBe(true);
  });
});
