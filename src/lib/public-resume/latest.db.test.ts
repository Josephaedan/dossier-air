import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { renderPdfWithPreview } from "@/lib/pdf/render";
import { saveProfileSettings } from "@/lib/profiles";
import { loadSettings } from "@/lib/settings-data";
import { testBlobStore } from "@/test/blob";
import { createTestClient, resetDatabase } from "@/test/db";

import { seedBuiltIns } from "../../../prisma/seed/built-ins";

import { LATEST_RESUME_PATH, LATEST_RESUME_PREVIEW_PATH, latestResumePdf, latestResumePreview } from "./latest";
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
vi.mock("@/lib/pdf/render", () => ({
  renderPdfWithPreview: vi.fn(async (path: string) => {
    const n = ++renders;
    return { pdf: new TextEncoder().encode(`%PDF ${path} #${n}`), preview: new TextEncoder().encode(`PNG ${path} #${n}`) };
  }),
}));

const prisma = () => db.client!;
const text = async (path: string) => {
  const bytes = await testBlobStore.get(path);
  return bytes && new TextDecoder().decode(bytes);
};
const stored = () => text(LATEST_RESUME_PATH);
const storedPreview = () => text(LATEST_RESUME_PREVIEW_PATH);

beforeEach(async () => {
  renders = 0;
  testBlobStore.clear();
  vi.mocked(renderPdfWithPreview).mockClear();
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  await prisma().profile.create({ data: { id: "second", name: "Design", sort: 1 } });
});
afterAll(() => prisma().$disconnect());

describe("the Latest resume (#15)", () => {
  it("is rendered from the Public resume's print page and stored when the Owner turns the Public resume on", async () => {
    await changePublicResume({ on: true });
    expect(renderPdfWithPreview).toHaveBeenCalledExactlyOnceWith("/print/public");
    expect(await stored()).toBe("%PDF /print/public #1");
    expect((await loadSettings()).latestResumeRenderedAt).toEqual(expect.any(String));
  });

  it("is kept with a PNG of its first page, taken in the same render, next to the PDF (#21)", async () => {
    await changePublicResume({ on: true });
    expect(renderPdfWithPreview).toHaveBeenCalledTimes(1);
    expect(LATEST_RESUME_PREVIEW_PATH).toBe("public/latest-resume.png");
    expect(await storedPreview()).toBe("PNG /print/public #1");
  });

  it("has its PNG replaced with the PDF when the Latest resume is rendered again (#21)", async () => {
    await changePublicResume({ on: true });
    await changePublicResume({ profileId: "second" });
    expect(await stored()).toBe("%PDF /print/public #2");
    expect(await storedPreview()).toBe("PNG /print/public #2");
  });

  it("keeps the new PDF and drops the old PNG when the picture couldn't be taken, so a hidden field never stays in a thumbnail (#21)", async () => {
    await changePublicResume({ on: true });
    vi.mocked(renderPdfWithPreview).mockResolvedValueOnce({ pdf: new TextEncoder().encode("%PDF new"), preview: null });
    await changePublicResume({ fields: { email: true, phone: false, address: false, location: false, links: true } });
    expect(await stored()).toBe("%PDF new");
    expect(await storedPreview()).toBeNull();
  });

  it("is rendered again, and the stored PDF replaced, when the Public profile changes", async () => {
    await changePublicResume({ on: true });
    await changePublicResume({ profileId: "second" });
    expect(renderPdfWithPreview).toHaveBeenCalledTimes(2);
    expect(await stored()).toBe("%PDF /print/public #2");
    expect((await loadSettings()).publicProfileId).toBe("second");
  });

  it("is rendered again when the Public fields change", async () => {
    await changePublicResume({ on: true });
    await changePublicResume({ fields: { email: true, phone: true, address: false, location: true, links: true } });
    expect(renderPdfWithPreview).toHaveBeenCalledTimes(2);
    expect(await stored()).toBe("%PDF /print/public #2");
  });

  it("is squeezed until it fits one page, unless the Base resume has that off (#88)", async () => {
    const pages = (count: number) => ({ pdf: new TextEncoder().encode(`%PDF ${"/Type /Page ".repeat(count)}`), preview: null });
    vi.mocked(renderPdfWithPreview).mockResolvedValueOnce(pages(2)).mockResolvedValueOnce(pages(2)).mockResolvedValueOnce(pages(1));
    await changePublicResume({ on: true });
    expect(vi.mocked(renderPdfWithPreview).mock.calls).toEqual([["/print/public"], ["/print/public?fit=1"], ["/print/public?fit=2"]]);

    await saveProfileSettings("second", { fitBaseResume: false });
    vi.mocked(renderPdfWithPreview).mockClear().mockResolvedValueOnce(pages(2));
    await changePublicResume({ profileId: "second" });
    expect(renderPdfWithPreview).toHaveBeenCalledExactlyOnceWith("/print/public");
  });

  it("is left alone when nothing it's made from changes: the budget, or the same choices again", async () => {
    await changePublicResume({ on: true });
    await changePublicResume({ budgetUsd: 20 });
    await changePublicResume({ profileId: null, fields: { email: true, phone: false, address: false, location: true, links: true } });
    expect(renderPdfWithPreview).toHaveBeenCalledTimes(1);
    expect((await loadSettings()).visitorBudgetUsd).toBe(20);
  });

  it("isn't rendered while the Public resume is off, however its choices change", async () => {
    await changePublicResume({ profileId: "second" });
    expect(renderPdfWithPreview).not.toHaveBeenCalled();
    expect(await stored()).toBeNull();
    expect(await latestResumePdf()).toBeNull();
  });

  it("is removed when the Public resume is turned off", async () => {
    await changePublicResume({ on: true });
    await changePublicResume({ on: false });
    expect(await stored()).toBeNull();
    expect(await storedPreview()).toBeNull();
    expect((await loadSettings()).latestResumeRenderedAt).toBeNull();
  });

  it("keeps the old PDF in place, with its render time, until the new one replaces it in one go", async () => {
    await changePublicResume({ on: true });
    const first = (await loadSettings()).latestResumeRenderedAt;
    let release!: () => void;
    vi.mocked(renderPdfWithPreview).mockImplementationOnce(() => new Promise<{ pdf: Uint8Array; preview: Uint8Array | null }>((resolve) => (release = () => resolve({ pdf: new TextEncoder().encode("%PDF new"), preview: new TextEncoder().encode("PNG new") }))));
    const change = changePublicResume({ profileId: "second" });
    await vi.waitFor(() => expect(renderPdfWithPreview).toHaveBeenCalledTimes(2));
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
    vi.mocked(renderPdfWithPreview).mockRejectedValueOnce(new Error("Chromium crashed"));
    await expect(changePublicResume({ fields: { email: true, phone: false, address: false, location: false, links: true } })).rejects.toThrow("Chromium crashed");
    expect(await stored()).toBeNull();
    expect(await storedPreview()).toBeNull();
    // The settings are saved, and the next request renders from them.
    expect((await loadSettings()).publicFields.location).toBe(false);
    expect(await latestResumePdf()).toBeNull();
  });

  it("is removed, not rendered, when the Public profile the Owner chose has been deleted", async () => {
    await changePublicResume({ on: true, profileId: "second" });
    await prisma().profile.delete({ where: { id: "second" } });
    vi.mocked(renderPdfWithPreview).mockClear();
    await changePublicResume({ fields: { email: false, phone: false, address: false, location: true, links: true } });
    expect(renderPdfWithPreview).not.toHaveBeenCalled();
    expect(await stored()).toBeNull();
    expect(await storedPreview()).toBeNull();
  });

  it("is read from storage, and never rendered by the reading, when it's on", async () => {
    await prisma().setting.create({ data: { key: "publicResume", value: "true" } });
    expect(await latestResumePdf()).toBeNull();
    await testBlobStore.put(LATEST_RESUME_PATH, "%PDF stored");
    expect(new TextDecoder().decode((await latestResumePdf())!)).toBe("%PDF stored");
    expect(renderPdfWithPreview).not.toHaveBeenCalled();
  });
});

describe("the Latest resume's preview image (#21)", () => {
  it("is read from storage, and never rendered by the reading, when the Public resume is on", async () => {
    await prisma().setting.create({ data: { key: "publicResume", value: "true" } });
    expect(await latestResumePreview()).toBeNull();
    await testBlobStore.put(LATEST_RESUME_PREVIEW_PATH, "PNG stored");
    expect(new TextDecoder().decode((await latestResumePreview())!)).toBe("PNG stored");
    expect(renderPdfWithPreview).not.toHaveBeenCalled();
  });

  it("is null while the Public resume is off, even if a file is left in storage", async () => {
    await testBlobStore.put(LATEST_RESUME_PREVIEW_PATH, "PNG stored");
    expect(await latestResumePreview()).toBeNull();
  });
});

