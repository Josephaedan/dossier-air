import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { renderPdfWithPreview } from "@/lib/pdf/render";
import { loadSettings } from "@/lib/settings-data";
import { testBlobStore } from "@/test/blob";
import { createTestClient, resetDatabase } from "@/test/db";

import { seedBuiltIns } from "../../../../prisma/seed/built-ins";

import { addPublicOrigin, removePublicOrigin, renderLatestResumeNow, savePublicResume } from "./public-resume-actions";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => ({ persistent: false, issuedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) }),
}));
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));
vi.mock("@/lib/pdf/render", () => ({ renderPdfWithPreview: vi.fn(async () => ({ pdf: new TextEncoder().encode("%PDF"), preview: new TextEncoder().encode("PNG") })) }));

const prisma = () => db.client!;

beforeEach(async () => {
  testBlobStore.clear();
  vi.mocked(renderPdfWithPreview).mockClear();
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  await prisma().profile.create({ data: { id: "second", name: "Design", sort: 1 } });
});
afterAll(() => prisma().$disconnect());

describe("Settings → Public resume (#15)", () => {
  it("turns the Public resume on, with the Latest resume rendered", async () => {
    expect(await savePublicResume({ on: true })).toEqual({ ok: true, data: expect.objectContaining({ on: true }) });
    expect((await loadSettings()).publicResume).toBe(true);
    expect(renderPdfWithPreview).toHaveBeenCalledWith("/print/public");
    expect(testBlobStore.pathnames("public/")).toEqual(["public/latest-resume.pdf", "public/latest-resume.png"]);
  });

  it("saves the Public profile, Public fields, Visitor theme and budget, rendering once for the three that change the resume", async () => {
    await savePublicResume({ on: true });
    vi.mocked(renderPdfWithPreview).mockClear();
    const fields = { email: true, phone: true, address: false, location: true, links: true };
    expect(await savePublicResume({ profileId: "second", fields, themeId: "classic", budgetUsd: 7.5 })).toMatchObject({ ok: true });
    expect(await loadSettings()).toMatchObject({ publicProfileId: "second", publicFields: fields, visitorThemeId: "classic", visitorBudgetUsd: 7.5 });
    expect(renderPdfWithPreview).toHaveBeenCalledTimes(1);
  });

  it("refuses a profile or a theme that doesn't exist, and a budget that makes no sense", async () => {
    expect(await savePublicResume({ profileId: "nope" })).toMatchObject({ ok: false, error: "That profile no longer exists." });
    expect(await savePublicResume({ themeId: "nope" })).toMatchObject({ ok: false, error: "That theme no longer exists." });
    for (const budgetUsd of [-1, 1001, Number.NaN]) expect(await savePublicResume({ budgetUsd })).toMatchObject({ ok: false });
    expect((await loadSettings()).publicProfileId).toBeNull();
  });

  it("keeps what it saved and says so when the Latest resume can't be rendered", async () => {
    vi.mocked(renderPdfWithPreview).mockRejectedValueOnce(new Error("Chromium crashed"));
    const result = await savePublicResume({ on: true });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("couldn't render") });
    expect((await loadSettings()).publicResume).toBe(true);
    expect(testBlobStore.pathnames("public/")).toEqual([]);
  });

  it("renders the Latest resume again on request, and only while it's on", async () => {
    expect(await renderLatestResumeNow({})).toMatchObject({ ok: false, error: "Turn the Public resume on first." });
    await savePublicResume({ on: true });
    vi.mocked(renderPdfWithPreview).mockClear();
    expect(await renderLatestResumeNow({})).toMatchObject({ ok: true, data: { renderedAt: expect.any(String) } });
    expect(renderPdfWithPreview).toHaveBeenCalledTimes(1);
  });

  it("won't render again while the Public profile is deleted", async () => {
    await savePublicResume({ on: true, profileId: "second" });
    await prisma().profile.delete({ where: { id: "second" } });
    vi.mocked(renderPdfWithPreview).mockClear();
    expect(await renderLatestResumeNow({})).toMatchObject({ ok: false, error: "Choose a Public profile first." });
    expect(renderPdfWithPreview).not.toHaveBeenCalled();
  });

  it("allows a site by its origin, once, and takes it off the list again", async () => {
    expect(await addPublicOrigin({ origin: " https://Me.Example/portfolio/ " })).toEqual({ ok: true, data: { origins: ["https://me.example"] } });
    expect(await addPublicOrigin({ origin: "https://me.example" })).toEqual({ ok: true, data: { origins: ["https://me.example"] } });
    expect(await addPublicOrigin({ origin: "http://localhost:4321" })).toMatchObject({ ok: true, data: { origins: ["https://me.example", "http://localhost:4321"] } });
    expect(await removePublicOrigin({ origin: "https://me.example" })).toEqual({ ok: true, data: { origins: ["http://localhost:4321"] } });
    expect((await loadSettings()).publicOrigins).toEqual(["http://localhost:4321"]);
  });

  it("refuses an address that isn't a web site's, and a twenty-first site", async () => {
    expect(await addPublicOrigin({ origin: "me.example" })).toMatchObject({ ok: false, error: expect.stringContaining("https://") });
    expect(await addPublicOrigin({ origin: "https://*.example" })).toMatchObject({ ok: false });
    for (let n = 0; n < 20; n++) await addPublicOrigin({ origin: `https://site${n}.example` });
    expect(await addPublicOrigin({ origin: "https://one-too-many.example" })).toMatchObject({ ok: false, error: expect.stringContaining("20") });
  });
});
