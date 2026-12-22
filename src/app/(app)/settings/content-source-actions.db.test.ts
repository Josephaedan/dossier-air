import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { buildExport } from "@/lib/data-export";
import { decryptSecret, CONTENT_SOURCE_TOKEN } from "@/lib/secrets";
import { loadSettings } from "@/lib/settings-data";
import { FakeGitHub } from "@/test/fake-github";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { saveContentSource, sendProposedChanges, syncPortfolioNow } from "./content-source-actions";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => ({ persistent: false, issuedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) }),
}));
vi.mock("@/lib/env", () => ({
  env: { DOSSIER_SECRET: "s".repeat(32), DOSSIER_GITHUB_TEST_BASE_URL: "https://api.github.test" },
}));

const prisma = () => db.client!;

beforeEach(async () => {
  await resetDatabase(prisma());
  vi.unstubAllGlobals();
});
afterAll(() => {
  vi.unstubAllGlobals();
  return prisma().$disconnect();
});

describe("Settings → Content source actions (#22)", () => {
  it("defaults to Dossier Air, saves Git repository settings with an encrypted token, and never returns plaintext token", async () => {
    expect((await loadSettings()).contentSource).toBe("dossier");

    const saved = await saveContentSource({
      source: "git",
      repo: "octocat/portfolio",
      branch: "main",
      contentPath: "/content/",
      token: { action: "set", value: "ghp_secret_repo_token" },
    });

    expect(saved).toEqual({
      ok: true,
      data: {
        source: "git",
        repo: "octocat/portfolio",
        branch: "main",
        contentPath: "content",
        tokenState: "set",
        lastSyncedAt: null,
      },
      toast: "Content source saved.",
    });
    expect(JSON.stringify(saved)).not.toContain("ghp_secret_repo_token");

    const settings = await loadSettings();
    expect(settings.contentSourceTokenEnc).not.toBeNull();
    expect(settings.contentSourceTokenEnc).not.toContain("ghp_secret_repo_token");
    expect(decryptSecret(CONTENT_SOURCE_TOKEN, settings.contentSourceTokenEnc!)).toBe("ghp_secret_repo_token");

    // Keeping the token leaves it intact; clearing removes it.
    const kept = await saveContentSource({
      source: "git",
      repo: "octocat/portfolio",
      branch: "trunk",
      contentPath: "data",
      token: { action: "keep" },
    });
    expect(kept).toMatchObject({ ok: true, data: { branch: "trunk", contentPath: "data", tokenState: "set" } });

    const cleared = await saveContentSource({
      source: "dossier",
      repo: "octocat/portfolio",
      branch: "trunk",
      contentPath: "data",
      token: { action: "clear" },
    });
    expect(cleared).toMatchObject({ ok: true, data: { source: "dossier", tokenState: "none" } });
    expect((await loadSettings()).contentSourceTokenEnc).toBeNull();
  });

  it("refuses invalid repository slugs when Git mode is selected", async () => {
    const result = await saveContentSource({
      source: "git",
      repo: "not-a-repo",
      branch: "main",
      contentPath: "content",
      token: { action: "keep" },
    });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("owner/repo") });
  });

  it("syncs from the configured GitHub repository via HTTP and refuses when not configured", async () => {
    expect(await syncPortfolioNow({})).toMatchObject({ ok: false, error: expect.stringContaining("Git repository") });

    await saveContentSource({
      source: "git",
      repo: "octocat/portfolio",
      branch: "main",
      contentPath: "content",
      token: { action: "set", value: "ghp_sync_token" },
    });

    const sha = "a".repeat(40);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/git/trees/main?recursive=1")) {
          return new Response(JSON.stringify({ tree: [{ path: "content/technologies/rust.json", type: "blob", sha }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.endsWith(`/git/blobs/${sha}`)) {
          return new Response(
            JSON.stringify({
              content: Buffer.from(JSON.stringify({ name: "Rust", subtitle: "Systems language" }), "utf8").toString("base64"),
              encoding: "base64",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("Not found", { status: 404 });
      }),
    );

    const synced = await syncPortfolioNow({});
    expect(synced).toMatchObject({
      ok: true,
      data: {
        counts: { experience: 0, projects: 0, education: 0, achievements: 0, technologies: 1 },
        added: 1,
        updated: 0,
        removed: 0,
      },
    });
    expect(await prisma().skill.findFirst({ where: { name: "Rust" } })).not.toBeNull();
  });

  it("excludes Content source settings and token from data exports", async () => {
    await saveContentSource({
      source: "git",
      repo: "octocat/portfolio",
      branch: "main",
      contentPath: "content",
      token: { action: "set", value: "ghp_never_export" },
    });
    const data = await buildExport(prisma(), { includeApiKey: true });
    const keys = data.settings.map((s) => s.key);
    for (const key of [
      "contentSource",
      "contentSourceRepo",
      "contentSourceBranch",
      "contentSourcePath",
      "contentSourceTokenEnc",
      "contentSourceLastSyncedAt",
    ]) {
      expect(keys).not.toContain(key);
    }
    expect(JSON.stringify(data)).not.toContain("ghp_never_export");
  });

  it("returns a generic error message when sync throws an unexpected non-ContentSourceError", async () => {
    await saveContentSource({
      source: "git",
      repo: "octocat/portfolio",
      branch: "main",
      contentPath: "content",
      token: { action: "set", value: "ghp_sync_token" },
    });

    const syncModule = await import("@/lib/content-source/sync");
    const spy = vi.spyOn(syncModule, "syncFromPortfolio").mockRejectedValueOnce(new Error("INTERNAL_DB_SECRET_DETAIL"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const result = await syncPortfolioNow({});
      expect(result).toEqual({ ok: false, error: "Couldn't sync from portfolio. Try again." });
      expect(JSON.stringify(result)).not.toContain("INTERNAL_DB_SECRET_DETAIL");
    } finally {
      spy.mockRestore();
      consoleSpy.mockRestore();
    }
  });

  it("keeps Portfolio content mappings and Proposed changes out of data exports (#24)", async () => {
    const experience = await prisma().experience.create({ data: { profileId: TEST_PROFILE_ID, role: "A", company: "B" } });
    await prisma().portfolioEntry.create({
      data: { profileId: TEST_PROFILE_ID, kind: "EXPERIENCE", entryId: experience.id, path: "content/experience/b.md", proposal: "EDITED", baseline: "BASELINE-TEXT", original: "ORIGINAL-TEXT", pushedHash: "abc" },
    });
    await prisma().contentProposal.create({ data: { profileId: TEST_PROFILE_ID, branch: "dossier-air/proposed-changes", prNumber: 4, prUrl: "https://github.com/octocat/portfolio/pull/4" } });

    const exported = JSON.stringify(await buildExport(prisma(), { includeApiKey: true }));

    for (const text of ["BASELINE-TEXT", "ORIGINAL-TEXT", "content/experience/b.md", "pull/4", "pushedHash", "dossier-air/proposed-changes"]) {
      expect(exported).not.toContain(text);
    }
  });
});

describe("Proposed changes and the Content source settings (#24)", () => {
  const connect = (repo = "octocat/portfolio", source: "git" | "dossier" = "git") =>
    saveContentSource({ source, repo, branch: "main", contentPath: "content", token: { action: "set", value: "ghp_secret_repo_token" } });

  const propose = async (name = "b") => {
    const experience = await prisma().experience.create({ data: { profileId: TEST_PROFILE_ID, role: "A", company: "B" } });
    await prisma().portfolioEntry.create({
      data: { profileId: TEST_PROFILE_ID, kind: "EXPERIENCE", entryId: experience.id, path: `content/experience/${name}.md`, proposal: "EDITED", baseline: "x", pushedHash: "abc" },
    });
    const added = await prisma().project.create({ data: { profileId: TEST_PROFILE_ID, name: "New" } });
    await prisma().portfolioEntry.create({ data: { profileId: TEST_PROFILE_ID, kind: "PROJECT", entryId: added.id, path: `content/projects/${name}.md`, proposal: "ADDED" } });
    await prisma().contentProposal.create({ data: { profileId: TEST_PROFILE_ID, branch: "dossier-air/proposed-changes", prNumber: 4, prUrl: "https://github.com/octocat/portfolio/pull/4" } });
  };

  it("drops them when the repository is disconnected or another one is connected, and keeps them while it stays", async () => {
    await connect();
    await propose();

    await connect();
    expect(await prisma().portfolioEntry.count({ where: { proposal: { not: null } } })).toBe(2);
    expect(await prisma().contentProposal.count()).toBe(1);

    await connect("octocat/other");
    expect(await prisma().portfolioEntry.count({ where: { proposal: { not: null } } })).toBe(0);
    expect(await prisma().contentProposal.count()).toBe(0);
    // What was added stays in the profile; it just isn't proposed any more.
    expect(await prisma().project.count()).toBe(1);

    await propose("c");
    await connect("octocat/other", "dossier");
    expect(await prisma().contentProposal.count()).toBe(0);
    expect(await prisma().portfolioEntry.count({ where: { proposal: { not: null } } })).toBe(0);
  });

  it("sends them on request, and says why it couldn't", async () => {
    expect(await sendProposedChanges({})).toMatchObject({ ok: false, error: expect.stringContaining("Git repository") });
    await connect();
    const gh = new FakeGitHub({ "content/experience/b.md": "---\nrole: A\ncompany: B\n---\n" });
    vi.stubGlobal("fetch", gh.fetch);
    const loaded = await (await import("@/lib/content-source/load")).loadGitHubContentAdapter(prisma());
    if (!loaded.ok) throw new Error(loaded.error);
    await (await import("@/lib/content-source/sync")).syncFromPortfolio(loaded.adapter);
    const experience = await prisma().experience.findFirstOrThrow();
    await prisma().experience.update({ where: { id: experience.id }, data: { role: "Staff" } });

    gh.fail = () => ({ status: 500, body: {} });
    expect(await sendProposedChanges({})).toMatchObject({ ok: false, error: expect.stringContaining("GitHub returned an error") });

    gh.fail = null;
    expect(await sendProposedChanges({})).toMatchObject({ ok: true, data: { pullRequest: { number: 1 } } });
    expect(gh.openPulls()).toHaveLength(1);
  });
});
