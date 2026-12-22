import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cancelJob, retryJob } from "@/lib/jobs/runner";
import { renderPdfWithPreview } from "@/lib/pdf/render";
import { testBlobStore } from "@/test/blob";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { seedBuiltIns } from "../../../prisma/seed/built-ins";

import { verifyRenderHandoffToken, RENDER_HANDOFF_HEADER } from "./handoff-token";
import { queueLatestResume } from "./queue";
import { latestResumeTiming } from "./render-job";

// On Vercel the function that handles a profile edit has no Chromium (ADR-0007), so
// the Latest resume's job must be handed to the one function that does (#62), not
// run in the caller's after(). Everywhere else it still runs in-process (queue.db.test.ts).
const db = vi.hoisted(() => ({ raw: undefined as ReturnType<typeof createTestClient> | undefined, client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  const { watchProfileWrites } = await import("./watch-writes");
  db.raw = createTestClient();
  db.client = watchProfileWrites(db.raw);
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({
  env: { DOSSIER_SECRET: "s".repeat(32), VERCEL: "1", VERCEL_ENV: "production", DOSSIER_PUBLIC_URL: "https://dossier.example.com" },
}));
vi.mock("@/lib/pdf/render", () => ({
  renderPdfWithPreview: vi.fn(async () => ({ pdf: new TextEncoder().encode("%PDF"), preview: null })),
}));

const until = (check: () => unknown) => vi.waitFor(check, { timeout: 15_000, interval: 25 });
const raw = () => db.raw!;
const prisma = () => db.client!;
const jobs = () => raw().job.findMany({ where: { type: "render-latest-resume" }, orderBy: { createdAt: "asc" } });
const edit = (name: string) => prisma().skill.create({ data: { profileId: TEST_PROFILE_ID, name } });
const publicResume = () => raw().setting.upsert({ where: { key: "publicResume" }, create: { key: "publicResume", value: "true" }, update: { value: "true" } });
const fetchMock = vi.fn<typeof fetch>();

beforeEach(async () => {
  latestResumeTiming.ms = 40;
  testBlobStore.clear();
  vi.mocked(renderPdfWithPreview).mockClear();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(null, { status: 202 }));
  vi.stubGlobal("fetch", fetchMock);
  await resetDatabase(raw());
  await seedBuiltIns(raw());
});
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const { id } of await raw().job.findMany({ select: { id: true } })) await cancelJob(id);
});
afterAll(async () => {
  await raw().$disconnect();
});

describe("handing the Latest resume's render to the function that has Chromium (#62)", () => {
  it("hands a profile edit's job off instead of rendering it in the caller's function", async () => {
    await publicResume();
    await edit("Figma");
    await until(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [job] = await jobs();
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://dossier.example.com/api/internal/render-latest-resume");
    expect(String(url)).not.toContain("token");
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("manual");
    const headers = new Headers(init?.headers);
    expect(verifyRenderHandoffToken(headers.get(RENDER_HANDOFF_HEADER), job.id)).toBe(true);
    expect(JSON.parse(String(init?.body))).toEqual({ jobId: job.id });
    // This function rendered nothing, and left the job for the one it handed it to.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(renderPdfWithPreview).not.toHaveBeenCalled();
    expect((await jobs())[0].status).toBe("QUEUED");
  });

  it("hands a burst of edits off once", async () => {
    await publicResume();
    latestResumeTiming.ms = 500;
    for (const name of ["A", "B", "C"]) await edit(name);
    await until(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await jobs()).toHaveLength(1);
  });

  it("hands a Visitor's render off too", async () => {
    await publicResume();
    await queueLatestResume({ visitor: true });
    await until(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(renderPdfWithPreview).not.toHaveBeenCalled();
  });

  it("hands a retried job off too, never running it in whichever function retried it", async () => {
    await publicResume();
    const job = await raw().job.create({ data: { type: "render-latest-resume", key: "public-resume", input: {}, status: "FAILED", error: "x" } });
    expect(await retryJob(job.id)).toBe(true);
    await until(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(renderPdfWithPreview).not.toHaveBeenCalled();
  });

  it.each([
    ["the network fails", () => fetchMock.mockRejectedValue(new TypeError("fetch failed")), /couldn't hand/i],
    ["it answers with an error", () => fetchMock.mockResolvedValue(new Response("nope", { status: 500 })), /500/],
    ["Deployment Protection answers 401", () => fetchMock.mockResolvedValue(new Response("login", { status: 401 })), /401/],
    ["it redirects (to a login page)", () => fetchMock.mockResolvedValue(new Response(null, { status: 307, headers: { location: "https://vercel.com/login" } })), /307/],
  ])("fails the job with a reason when %s, so it never stays queued", async (_name, setup, message) => {
    setup();
    await publicResume();
    await edit("Figma");
    await until(async () => expect((await jobs())[0].status).toBe("FAILED"));
    expect((await jobs())[0].error).toMatch(message);
    // A stranded job would fold every later request into itself; a failed one doesn't.
    fetchMock.mockResolvedValue(new Response(null, { status: 202 }));
    await edit("Notion");
    await until(async () => expect(await jobs()).toHaveLength(2));
    await until(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it("fails a job left queued by a caller that stopped before handing it off, when the next render is asked for", async () => {
    await publicResume();
    const stranded = await raw().job.create({ data: { type: "render-latest-resume", key: "public-resume", input: {} } });
    await raw().$executeRaw`UPDATE "Job" SET "updatedAt" = (now() at time zone 'utc') - interval '10 minutes' WHERE id = ${stranded.id}`;
    await queueLatestResume();
    const all = await jobs();
    expect(all).toHaveLength(2);
    expect(all[0].status).toBe("FAILED");
    expect(all[0].error).toMatch(/never started/i);
    await until(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });
});
