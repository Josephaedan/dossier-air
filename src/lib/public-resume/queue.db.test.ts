import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cancelJob } from "@/lib/jobs/runner";
import { renderPdfWithPreview } from "@/lib/pdf/render";
import { testBlobStore } from "@/test/blob";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { seedBuiltIns } from "../../../prisma/seed/built-ins";

import { LATEST_RESUME_PATH } from "./latest";
import { queueLatestResume } from "./queue";
import { latestResumeTiming } from "./render-job";

// Edits to the Public profile's content bring the Latest resume up to date in the
// background (#15): a job, not the edit's own request, and one for a burst of edits.
const db = vi.hoisted(() => ({ raw: undefined as ReturnType<typeof createTestClient> | undefined, client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/content-source/proposal-hook", () => ({ onProposalWrite: vi.fn(async () => {}) }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  const { watchProfileWrites } = await import("./watch-writes");
  db.raw = createTestClient();
  db.client = watchProfileWrites(db.raw);
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));
// Each render is held until the test lets it go, and says which render it was.
const renders = vi.hoisted(() => ({ count: 0, release: [] as (() => void)[], held: true }));
vi.mock("@/lib/pdf/render", () => ({
  renderPdfWithPreview: vi.fn(async () => {
    const n = ++renders.count;
    if (renders.held) await new Promise<void>((resolve) => renders.release.push(resolve));
    return { pdf: new TextEncoder().encode(`%PDF #${n}`), preview: new TextEncoder().encode(`PNG #${n}`) };
  }),
}));

// The first job loads every job type, which takes a moment.
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 15_000, interval: 25 });
const raw = () => db.raw!;
const prisma = () => db.client!;
const jobs = () => raw().job.findMany({ where: { type: "render-latest-resume" }, orderBy: { createdAt: "asc" } });
const stored = async () => {
  const bytes = await testBlobStore.get(LATEST_RESUME_PATH);
  return bytes && new TextDecoder().decode(bytes);
};
const edit = (name: string) => prisma().skill.create({ data: { profileId: TEST_PROFILE_ID, name } });
const publicResume = (on = true) => raw().setting.upsert({ where: { key: "publicResume" }, create: { key: "publicResume", value: String(on) }, update: { value: String(on) } });

beforeEach(async () => {
  latestResumeTiming.ms = 40;
  renders.count = 0;
  renders.release = [];
  renders.held = false;
  testBlobStore.clear();
  vi.mocked(renderPdfWithPreview).mockClear();
  await resetDatabase(raw());
  await seedBuiltIns(raw());
});
afterEach(async () => {
  // A job still waiting must not wake in the next test.
  for (const { id } of await raw().job.findMany({ select: { id: true } })) await cancelJob(id);
});
afterAll(async () => {
  await raw().$disconnect();
});

describe("keeping the Latest resume up to date with edits (#15)", () => {
  it("renders it in the background after an edit, and not before the edit has returned", async () => {
    await publicResume();
    await edit("Figma");
    // The edit returned with the job only queued or waiting: nothing is rendered yet.
    expect(renderPdfWithPreview).not.toHaveBeenCalled();
    await until(async () => expect(await stored()).toBe("%PDF #1"));
    // The PDF is put before the render time is saved (latest.ts), so wait for that too.
    await until(async () => expect((await raw().setting.findUnique({ where: { key: "latestResumeRenderedAt" } }))?.value).toEqual(expect.any(String)));
  });

  it("folds a burst of edits into one job and one render", async () => {
    await publicResume();
    // Long enough that the render only starts once every edit has returned: each edit also tells
    // the Portfolio webhooks (#28), so a burst takes longer than the default 40 ms.
    latestResumeTiming.ms = 500;
    for (const name of ["A", "B", "C", "D", "E"]) await edit(name);
    await until(async () => expect(await stored()).toBe("%PDF #1"));
    expect(await jobs()).toHaveLength(1);
    expect(renderPdfWithPreview).toHaveBeenCalledTimes(1);
  });

  it("does nothing while the Public resume is off", async () => {
    await edit("Figma");
    await prisma().setting.create({ data: { key: "paper", value: "LETTER" } });
    expect(await jobs()).toHaveLength(0);
  });

  it("queues another render for an edit made while one is under way, and the newer one stays", async () => {
    await publicResume();
    renders.held = true;
    await edit("A");
    await until(() => expect(renderPdfWithPreview).toHaveBeenCalledTimes(1));
    await edit("B");
    await until(() => expect(renderPdfWithPreview).toHaveBeenCalledTimes(2));
    expect(await jobs()).toHaveLength(2);
    // The newer render finishes first; the older one, finishing after it, doesn't replace it.
    renders.release[1]();
    await until(async () => expect(await stored()).toBe("%PDF #2"));
    renders.release[0]();
    await until(async () => expect((await raw().job.findMany({ where: { status: "DONE" } })).length).toBe(2));
    expect(await stored()).toBe("%PDF #2");
  });

  it("renders nothing if the Public resume was turned off while it waited", async () => {
    await publicResume();
    await edit("A");
    await publicResume(false);
    await until(async () => expect((await jobs())[0].status).toBe("DONE"));
    expect(renderPdfWithPreview).not.toHaveBeenCalled();
  });

  it("removes the stored Latest resume, and renders nothing, when the Public profile was deleted", async () => {
    await publicResume();
    await raw().profile.create({ data: { id: "second", name: "Design", sort: 1 } });
    await raw().setting.create({ data: { key: "publicProfileId", value: "second" } });
    await testBlobStore.put(LATEST_RESUME_PATH, "%PDF old");
    await prisma().profile.delete({ where: { id: "second" } });
    await until(async () => expect(await stored()).toBeNull());
    expect(renderPdfWithPreview).not.toHaveBeenCalled();
  });

  it("copes with more simultaneous edits than the database has connections, queueing one job", async () => {
    await publicResume();
    latestResumeTiming.ms = 500;
    await Promise.all(Array.from({ length: 40 }, () => queueLatestResume()));
    expect(await jobs()).toHaveLength(1);
  });

  it("queues one job however many Visitors find nothing stored, and none again right after a render failed", async () => {
    await publicResume();
    vi.mocked(renderPdfWithPreview).mockRejectedValueOnce(new Error("Chromium crashed"));
    // Long enough that the render only starts once every Visitor has been through.
    latestResumeTiming.ms = 500;
    await Promise.all(Array.from({ length: 6 }, () => queueLatestResume({ visitor: true })));
    expect(await jobs()).toHaveLength(1);
    await until(async () => expect((await jobs())[0].status).toBe("FAILED"));
    await queueLatestResume({ visitor: true });
    expect(await jobs()).toHaveLength(1);
    // The Owner's own edit isn't held back by that.
    await queueLatestResume();
    expect(await jobs()).toHaveLength(2);
  });
});
