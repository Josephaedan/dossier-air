import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cancelJob } from "@/lib/jobs/runner";
import { renderPdfWithPreview } from "@/lib/pdf/render";
import { RENDER_HANDOFF_HEADER, signRenderHandoffToken } from "@/lib/public-resume/handoff-token";
import { latestResumeTiming } from "@/lib/public-resume/render-job";
import { testBlobStore } from "@/test/blob";
import { createTestClient, resetDatabase } from "@/test/db";

import { seedBuiltIns } from "../../../../../prisma/seed/built-ins";

import { POST } from "./route";

const db = vi.hoisted(() => ({ raw: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.raw = createTestClient();
  return { prisma: db.raw };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32), VERCEL: "1" } }));
const renders = vi.hoisted(() => ({ release: [] as (() => void)[] }));
vi.mock("@/lib/pdf/render", () => ({
  renderPdfWithPreview: vi.fn(async () => {
    await new Promise<void>((resolve) => renders.release.push(resolve));
    return { pdf: new TextEncoder().encode("%PDF"), preview: null };
  }),
}));

const raw = () => db.raw!;
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 15_000, interval: 25 });
const call = (jobId: string, token = signRenderHandoffToken(jobId)) =>
  POST(new Request("https://dossier.example.com/api/internal/render-latest-resume", { method: "POST", headers: { [RENDER_HANDOFF_HEADER]: token }, body: JSON.stringify({ jobId }) }));
const queued = (data: { type?: string; status?: "QUEUED" | "RUNNING" | "DONE" } = {}) =>
  raw().job.create({ data: { type: "render-latest-resume", key: "public-resume", input: {}, ...data } });

beforeEach(async () => {
  latestResumeTiming.ms = 0;
  renders.release = [];
  vi.mocked(renderPdfWithPreview).mockClear();
  testBlobStore.clear();
  await resetDatabase(raw());
  await seedBuiltIns(raw());
  await raw().setting.create({ data: { key: "publicResume", value: "true" } });
});
afterEach(async () => {
  for (const { id } of await raw().job.findMany({ select: { id: true } })) await cancelJob(id);
  renders.release.forEach((release) => release());
});
afterAll(async () => {
  await raw().$disconnect();
});

describe("POST /api/internal/render-latest-resume (#62)", () => {
  it("accepts a queued render job at once and renders it after answering, with the claim the runner uses", async () => {
    const job = await queued();
    const response = await call(job.id);
    // Answered while the render is still going: the caller isn't made to wait for it.
    expect(response.status).toBe(202);
    await until(() => expect(renderPdfWithPreview).toHaveBeenCalledTimes(1));
    expect((await raw().job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("RUNNING");
    renders.release[0]();
    await until(async () => expect((await raw().job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("DONE"));
    expect(await testBlobStore.get("public/latest-resume.pdf")).not.toBeNull();
  });

  it("doesn't run a job twice when the call is replayed or repeated", async () => {
    const job = await queued();
    const token = signRenderHandoffToken(job.id);
    expect((await call(job.id, token)).status).toBe(202);
    await until(() => expect(renderPdfWithPreview).toHaveBeenCalledTimes(1));
    expect((await call(job.id, token)).status).toBe(409);
    renders.release[0]();
    await until(async () => expect((await raw().job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("DONE"));
    expect((await call(job.id, token)).status).toBe(409);
    expect(renderPdfWithPreview).toHaveBeenCalledTimes(1);
  });

  it("runs a job once when two calls arrive together", async () => {
    const job = await queued();
    const statuses = (await Promise.all([call(job.id), call(job.id)])).map((response) => response.status).sort();
    expect(statuses.filter((status) => status === 202).length).toBeGreaterThanOrEqual(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(renderPdfWithPreview).toHaveBeenCalledTimes(1);
  });

  it("refuses jobs that aren't queued render jobs, even with a token for them", async () => {
    const other = await queued({ type: "score-posting" });
    expect((await call(other.id)).status).toBe(404);
    expect((await call("no-such-job")).status).toBe(404);
    expect((await call((await queued({ status: "DONE" })).id)).status).toBe(409);
    expect(renderPdfWithPreview).not.toHaveBeenCalled();
    expect((await raw().job.findUniqueOrThrow({ where: { id: other.id } })).status).toBe("QUEUED");
  });
});
