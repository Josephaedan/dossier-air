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
    expect(second.updated).toBe(5);
    expect(second.removed).toBe(1);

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
});
