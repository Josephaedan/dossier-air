import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { renderPdf } from "@/lib/pdf/render";
import { loadSettings } from "@/lib/settings-data";
import { testBlobStore } from "@/test/blob";
import { createTestClient, resetDatabase } from "@/test/db";

import { seedBuiltIns } from "../../../prisma/seed/built-ins";

import { LATEST_RESUME_PATH, latestResumePdf } from "./latest";
import { changePublicResume } from "./settings";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));
// Each render gives a different file, so a replaced one can be told from the old.
let renders = 0;
vi.mock("@/lib/pdf/render", () => ({ renderPdf: vi.fn(async (path: string) => new TextEncoder().encode(`%PDF ${path} #${++renders}`)) }));

const prisma = () => db.client!;
const stored = async () => {
  const bytes = await testBlobStore.get(LATEST_RESUME_PATH);
  return bytes && new TextDecoder().decode(bytes);
};

beforeEach(async () => {
  renders = 0;
  testBlobStore.clear();
  vi.mocked(renderPdf).mockClear();
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  await prisma().profile.create({ data: { id: "second", name: "Design", sort: 1 } });
});
afterAll(() => prisma().$disconnect());

describe("the Latest resume (#15)", () => {
  it("is rendered from the Public resume's print page and stored when the Owner turns the Public resume on", async () => {
    await changePublicResume({ on: true });
    expect(renderPdf).toHaveBeenCalledExactlyOnceWith("/print/public");
    expect(await stored()).toBe("%PDF /print/public #1");
    expect((await loadSettings()).latestResumeRenderedAt).toEqual(expect.any(String));
  });

  it("is rendered again, and the stored PDF replaced, when the Public profile changes", async () => {
    await changePublicResume({ on: true });
    await changePublicResume({ profileId: "second" });
    expect(renderPdf).toHaveBeenCalledTimes(2);
    expect(await stored()).toBe("%PDF /print/public #2");
    expect((await loadSettings()).publicProfileId).toBe("second");
  });

  it("is rendered again when the Public fields change", async () => {
    await changePublicResume({ on: true });
    await changePublicResume({ fields: { email: true, phone: true, address: false, location: true, links: true } });
    expect(renderPdf).toHaveBeenCalledTimes(2);
    expect(await stored()).toBe("%PDF /print/public #2");
  });

  it("is rendered again when the Visitor theme changes", async () => {
    await changePublicResume({ on: true });
    await changePublicResume({ themeId: "classic" });
    expect(renderPdf).toHaveBeenCalledTimes(2);
    expect(await stored()).toBe("%PDF /print/public #2");
  });

  it("is left alone when nothing it's made from changes: the budget, or the same choices again", async () => {
    await changePublicResume({ on: true });
    await changePublicResume({ budgetUsd: 20 });
    await changePublicResume({ profileId: null, themeId: "editorial", fields: { email: true, phone: false, address: false, location: true, links: true } });
    expect(renderPdf).toHaveBeenCalledTimes(1);
    expect((await loadSettings()).visitorBudgetUsd).toBe(20);
  });

  it("isn't rendered while the Public resume is off, however its choices change", async () => {
    await changePublicResume({ profileId: "second", themeId: "classic" });
    expect(renderPdf).not.toHaveBeenCalled();
    expect(await stored()).toBeNull();
    expect(await latestResumePdf()).toBeNull();
  });

  it("is removed when the Public resume is turned off", async () => {
    await changePublicResume({ on: true });
    await changePublicResume({ on: false });
    expect(await stored()).toBeNull();
    expect((await loadSettings()).latestResumeRenderedAt).toBeNull();
  });

  it("keeps the old PDF in place, with its render time, until the new one replaces it in one go", async () => {
    await changePublicResume({ on: true });
    const first = (await loadSettings()).latestResumeRenderedAt;
    let release!: () => void;
    vi.mocked(renderPdf).mockImplementationOnce(() => new Promise<Uint8Array>((resolve) => (release = () => resolve(new TextEncoder().encode("%PDF new")))));
    const change = changePublicResume({ themeId: "classic" });
    await vi.waitFor(() => expect(renderPdf).toHaveBeenCalledTimes(2));
    // While it renders, a Visitor still gets a PDF, and nothing says it has changed.
    expect(await stored()).toBe("%PDF /print/public #1");
    expect((await loadSettings()).latestResumeRenderedAt).toBe(first);
    release();
    await change;
    expect(await stored()).toBe("%PDF new");
    expect((await loadSettings()).latestResumeRenderedAt).not.toBe(first);
  });

  it("leaves no stale PDF behind when a render fails, so a hidden field never stays in the old file", async () => {
    await changePublicResume({ on: true });
    vi.mocked(renderPdf).mockRejectedValueOnce(new Error("Chromium crashed"));
    await expect(changePublicResume({ fields: { email: true, phone: false, address: false, location: false, links: true } })).rejects.toThrow("Chromium crashed");
    expect(await stored()).toBeNull();
    // The settings are saved, and the next request renders from them.
    expect((await loadSettings()).publicFields.location).toBe(false);
    expect(await latestResumePdf()).toBeNull();
  });

  it("is removed, not rendered, when the Public profile the Owner chose has been deleted", async () => {
    await changePublicResume({ on: true, profileId: "second" });
    await prisma().profile.delete({ where: { id: "second" } });
    vi.mocked(renderPdf).mockClear();
    await changePublicResume({ themeId: "classic" });
    expect(renderPdf).not.toHaveBeenCalled();
    expect(await stored()).toBeNull();
  });

  it("is read from storage, and never rendered by the reading, when it's on", async () => {
    await prisma().setting.create({ data: { key: "publicResume", value: "true" } });
    expect(await latestResumePdf()).toBeNull();
    await testBlobStore.put(LATEST_RESUME_PATH, "%PDF stored");
    expect(new TextDecoder().decode((await latestResumePdf())!)).toBe("%PDF stored");
    expect(renderPdf).not.toHaveBeenCalled();
  });
});
