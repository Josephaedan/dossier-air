import { createHash } from "node:crypto";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { CONTENT_SOURCE_TOKEN, encryptSecret } from "@/lib/secrets";
import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { POST } from "./route";

const SYNC_SECRET = "c".repeat(32);

const envState = vi.hoisted(() => ({
  CONTENT_SYNC_SECRET: "c".repeat(32) as string | undefined,
  DOSSIER_SECRET: "s".repeat(32),
  DOSSIER_GITHUB_TEST_BASE_URL: "https://api.github.test",
}));

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
const renderLatestResumeMock = vi.hoisted(() => vi.fn(async () => {}));
const logServerErrorMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: envState }));
vi.mock("@/lib/public-resume/latest", () => ({ renderLatestResume: renderLatestResumeMock }));
vi.mock("@/lib/log", () => ({ logServerError: logServerErrorMock }));

const prisma = () => db.client!;

function syncRequest(authorization?: string) {
  return new Request("https://dossier.example.com/api/content-source/sync", {
    method: "POST",
    headers: authorization ? { authorization } : {},
  });
}

function stubFakeGitHub(files: Map<string, string>) {
  const shaOf = (filePath: string) => createHash("sha1").update(`${filePath}\0${files.get(filePath) ?? ""}`).digest("hex");
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/git/trees/main")) {
      return new Response(
        JSON.stringify({ tree: [...files.keys()].map((filePath) => ({ path: filePath, type: "blob", sha: shaOf(filePath) })) }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.pathname.includes("/git/blobs/")) {
      const sha = url.pathname.split("/git/blobs/")[1];
      const match = [...files.entries()].find(([filePath]) => shaOf(filePath) === sha);
      if (!match) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      return new Response(
        JSON.stringify({ content: Buffer.from(match[1], "utf8").toString("base64"), encoding: "base64" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function configureGitSource(overrides: Partial<Parameters<typeof saveSettings>[0]> = {}) {
  await saveSettings(
    {
      contentSource: "git",
      contentSourceRepo: "octocat/portfolio",
      contentSourceBranch: "main",
      contentSourcePath: "content",
      contentSourceTokenEnc: encryptSecret(CONTENT_SOURCE_TOKEN, "ghp_route_test_token"),
      ...overrides,
    },
    prisma(),
  );
}

beforeEach(async () => {
  await resetDatabase(prisma());
  envState.CONTENT_SYNC_SECRET = SYNC_SECRET;
  envState.DOSSIER_SECRET = "s".repeat(32);
  envState.DOSSIER_GITHUB_TEST_BASE_URL = "https://api.github.test";
  renderLatestResumeMock.mockReset();
  renderLatestResumeMock.mockResolvedValue(undefined);
  logServerErrorMock.mockReset();
  vi.unstubAllGlobals();
});

afterAll(() => {
  vi.unstubAllGlobals();
  return prisma().$disconnect();
});

describe("POST /api/content-source/sync (#23)", () => {
  it("refuses calls without its secret, with a wrong secret, or while unset (401)", async () => {
    await configureGitSource();
    const fetchMock = stubFakeGitHub(new Map());

    const missing = await POST(syncRequest());
    expect(missing.status).toBe(401);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect(await missing.json()).toEqual({
      ok: false,
      error: "Send the CONTENT_SYNC_SECRET as a bearer token: Authorization: Bearer <secret>.",
    });

    const wrong = await POST(syncRequest(`Bearer ${"x".repeat(32)}`));
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("cache-control")).toBe("no-store");

    envState.CONTENT_SYNC_SECRET = undefined;
    const unset = await POST(syncRequest("Bearer undefined"));
    expect(unset.status).toBe(401);
    expect(unset.headers.get("cache-control")).toBe("no-store");

    expect(fetchMock).not.toHaveBeenCalled();
    expect(renderLatestResumeMock).not.toHaveBeenCalled();
  });

  it("returns 409 when Content source is not configured for Git or token is unreadable", async () => {
    const dossierMode = await POST(syncRequest(`Bearer ${SYNC_SECRET}`));
    expect(dossierMode.status).toBe(409);
    expect(dossierMode.headers.get("cache-control")).toBe("no-store");
    expect((await dossierMode.json()).ok).toBe(false);

    await configureGitSource({ contentSourceRepo: null });
    expect((await POST(syncRequest(`Bearer ${SYNC_SECRET}`))).status).toBe(409);

    await configureGitSource({ contentSourceTokenEnc: null });
    expect((await POST(syncRequest(`Bearer ${SYNC_SECRET}`))).status).toBe(409);

    await configureGitSource({ contentSourceTokenEnc: "not-valid-ciphertext" });
    const unreadable = await POST(syncRequest(`Bearer ${SYNC_SECRET}`));
    expect(unreadable.status).toBe(409);
    expect(unreadable.headers.get("cache-control")).toBe("no-store");
    expect((await unreadable.json()).error).toMatch(/token/i);

    await configureGitSource({ contentSourceRepo: "not-a-repo" });
    const badSlug = await POST(syncRequest(`Bearer ${SYNC_SECRET}`));
    expect(badSlug.status).toBe(409);
    expect(badSlug.headers.get("cache-control")).toBe("no-store");
    expect((await badSlug.json()).error).toMatch(/owner\/repo/i);

    await configureGitSource({ publicProfileId: "deleted-profile-id" });
    stubFakeGitHub(new Map([["content/technologies/ts.json", JSON.stringify({ name: "TypeScript" })]]));
    const missingProfile = await POST(syncRequest(`Bearer ${SYNC_SECRET}`));
    expect(missingProfile.status).toBe(409);
    expect(missingProfile.headers.get("cache-control")).toBe("no-store");
    expect((await missingProfile.json()).error).toMatch(/Public profile/i);
  });

  it("returns 500 when renderLatestResume fails after syncing changes so the workflow fails loudly", async () => {
    await configureGitSource({ publicResume: true });
    renderLatestResumeMock.mockRejectedValueOnce(new Error("Chromium failed"));
    stubFakeGitHub(new Map([["content/technologies/ts.json", JSON.stringify({ name: "TypeScript" })]]));

    const response = await POST(syncRequest(`Bearer ${SYNC_SECRET}`));
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toMatchObject({
      ok: false,
      error: "Synced profile changes, but failed to re-render the Latest resume.",
      added: 1,
      changed: true,
      latestResumeRendered: false,
    });
    expect(logServerErrorMock).toHaveBeenCalledTimes(1);
    expect(await prisma().skill.count({ where: { profileId: TEST_PROFILE_ID, name: "TypeScript" } })).toBe(1);
  });

  it("syncs changes, removes deleted entries, skips unparseable files by name, and re-renders Latest resume only on change", async () => {
    await configureGitSource({ publicResume: true });

    const files = new Map<string, string>([
      [
        "content/experience/acme.md",
        ["---", "role: Staff Engineer", "company: Acme Corp", "startDate: 2022-01", "endDate: Present", "---", "- Built sync"].join("\n"),
      ],
      [
        "content/achievements/award.md",
        ["---", "title: OSS Award", "date: 2023", "---", "- Shipped"].join("\n"),
      ],
      [
        "content/technologies/ts.json",
        JSON.stringify({ name: "TypeScript", group: "Languages" }),
      ],
      [
        "content/experience/broken.md",
        "---\nrole: Missing fence\ncompany: Oops",
      ],
      [
        "content/technologies/broken.json",
        "{ not json",
      ],
    ]);
    stubFakeGitHub(files);

    // 1. Initial sync imports valid files, skips bad files by name, and renders Latest resume.
    const first = await POST(syncRequest(`Bearer ${SYNC_SECRET}`));
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const firstBody = await first.json();
    expect(firstBody).toMatchObject({
      ok: true,
      added: 3,
      updated: 0,
      removed: 0,
      changed: true,
      latestResumeRendered: true,
      counts: { experience: 1, projects: 0, education: 0, achievements: 1, technologies: 1 },
    });
    expect(firstBody.skippedFiles.map((f: { path: string }) => f.path)).toEqual([
      "content/experience/broken.md",
      "content/technologies/broken.json",
    ]);
    expect(firstBody.warnings.some((w: string) => w.includes("content/experience/broken.md"))).toBe(true);
    expect(firstBody.warnings.some((w: string) => w.includes("content/technologies/broken.json"))).toBe(true);
    expect(await prisma().experience.count({ where: { profileId: TEST_PROFILE_ID } })).toBe(1);
    expect(await prisma().customSection.count({ where: { profileId: TEST_PROFILE_ID, title: "Achievements" } })).toBe(1);
    expect(renderLatestResumeMock).toHaveBeenCalledTimes(1);

    // 2. Re-sync with no changes does not re-render Latest resume.
    renderLatestResumeMock.mockClear();
    const noop = await POST(syncRequest(`Bearer ${SYNC_SECRET}`));
    expect(noop.status).toBe(200);
    expect(await noop.json()).toMatchObject({
      ok: true,
      added: 0,
      updated: 0,
      removed: 0,
      changed: false,
      latestResumeRendered: false,
    });
    expect(renderLatestResumeMock).not.toHaveBeenCalled();

    // 3. Delete experience and achievement files -> entries & empty Achievements section removed, Latest resume re-rendered.
    files.delete("content/experience/acme.md");
    files.delete("content/achievements/award.md");
    const deletion = await POST(syncRequest(`Bearer ${SYNC_SECRET}`));
    expect(deletion.status).toBe(200);
    expect(await deletion.json()).toMatchObject({
      ok: true,
      added: 0,
      updated: 0,
      removed: 2,
      changed: true,
      latestResumeRendered: true,
    });
    expect(await prisma().experience.count({ where: { profileId: TEST_PROFILE_ID } })).toBe(0);
    expect(await prisma().customSection.count({ where: { profileId: TEST_PROFILE_ID, title: "Achievements" } })).toBe(0);
    expect(await prisma().skill.count({ where: { profileId: TEST_PROFILE_ID, name: "TypeScript" } })).toBe(1);
    expect(renderLatestResumeMock).toHaveBeenCalledTimes(1);
  });

  it("returns 502 when GitHub refuses or fails (ContentSourceError)", async () => {
    await configureGitSource();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 })),
    );

    const response = await POST(syncRequest(`Bearer ${SYNC_SECRET}`));
    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      ok: false,
      error: "GitHub rejected the token. Check that it's valid and not expired.",
    });
  });

  it("returns 500 with a generic error message on unexpected failures", async () => {
    await configureGitSource();
    const syncModule = await import("@/lib/content-source/sync");
    const spy = vi.spyOn(syncModule, "syncFromPortfolio").mockRejectedValueOnce(new Error("SENSITIVE_DB_ERROR"));

    try {
      const response = await POST(syncRequest(`Bearer ${SYNC_SECRET}`));
      expect(response.status).toBe(500);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = await response.json();
      expect(body.ok).toBe(false);
      expect(JSON.stringify(body)).not.toContain("SENSITIVE_DB_ERROR");
      expect(logServerErrorMock).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});
