import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { saveProfileSettings } from "@/lib/profiles";
import { loadPublicResumeDocument } from "@/lib/public-resume/document";
import { changePublicResume } from "@/lib/public-resume/settings";
import { saveSettings } from "@/lib/settings-data";
import { testBlobStore } from "@/test/blob";
import { createTestClient, resetDatabase } from "@/test/db";

import { seedBuiltIns } from "../../../../../prisma/seed/built-ins";

import { renderPdfWithPreview } from "@/lib/pdf/render";
import { cancelJob } from "@/lib/jobs/runner";
import { latestResumeTiming } from "@/lib/public-resume/render-job";

import { GET, OPTIONS } from "./route";

// The Latest resume's address (#15), end to end but for Chromium: what the
// renderer would print (the print page's document) is written out as text.
const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));
vi.mock("@/lib/pdf/render", () => ({
  renderPdfWithPreview: vi.fn(async () => {
    const { profile, theme } = await loadPublicResumeDocument();
    const text = `${theme.id} ${JSON.stringify(profile.basics)}`;
    return { pdf: new TextEncoder().encode(`%PDF ${text}`), preview: new TextEncoder().encode(`PNG ${text}`) };
  }),
}));

const prisma = () => db.client!;
const ME = "https://me.example";
const request = (headers: Record<string, string> = {}, method = "GET") =>
  new Request("https://dossier.example/api/public/resume", { method, headers: { host: "dossier.example", ...headers } });
const get = (headers?: Record<string, string>) => GET(request(headers), undefined as never);
const text = async (response: Response) => new TextDecoder().decode(new Uint8Array(await response.arrayBuffer()));

beforeEach(async () => {
  // A job queued for a Visitor waits, so a test sees it queued and not rendered.
  latestResumeTiming.ms = 60_000;
  vi.mocked(renderPdfWithPreview).mockClear();
  testBlobStore.clear();
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  await prisma().profile.update({ where: { id: "first" }, data: { headline: "Backend engineer" } });
  await prisma().profile.create({ data: { id: "second", name: "Design", sort: 1, headline: "Design engineer" } });
  await prisma().profileField.createMany({
    data: [
      { key: "name", value: "Jane Doe" },
      { key: "email", value: "jane@example.com" },
      { key: "phone", value: "+31 6 1234 5678" },
      { key: "address", value: "12 Canal Street" },
    ],
  });
});
afterEach(async () => {
  for (const { id } of await prisma().job.findMany({ select: { id: true } })) await cancelJob(id);
});
afterAll(() => prisma().$disconnect());

describe("GET /api/public/resume: off or on", () => {
  it("answers as if it didn't exist while the Public resume is off, for any caller", async () => {
    for (const response of [await get(), await get({ origin: ME }), await OPTIONS(request({ origin: ME, "access-control-request-method": "GET" }, "OPTIONS"), undefined as never)]) {
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("");
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  it("serves the stored PDF once the Owner turns it on", async () => {
    await changePublicResume({ on: true });
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("content-disposition")).toBe('inline; filename="resume.pdf"');
    expect(await text(response)).toMatch(/^%PDF editorial /);
  });

  it("goes back to 404 when it's turned off again", async () => {
    await changePublicResume({ on: true });
    await changePublicResume({ on: false });
    expect((await get()).status).toBe(404);
  });
});

describe("GET /api/public/resume: Public fields and re-rendering", () => {
  it("leaves out the phone number and street address by default, and shows them once allowed", async () => {
    await changePublicResume({ on: true });
    const hidden = await text(await get());
    expect(hidden).toContain("jane@example.com");
    expect(hidden).not.toContain("+31 6 1234 5678");
    expect(hidden).not.toContain("12 Canal Street");

    await changePublicResume({ fields: { email: true, phone: true, address: true, location: true, links: true } });
    const shown = await text(await get());
    expect(shown).toContain("+31 6 1234 5678");
    expect(shown).toContain("12 Canal Street");

    await changePublicResume({ fields: { email: true, phone: false, address: false, location: true, links: true } });
    expect(await text(await get())).not.toContain("+31 6 1234 5678");
  });

  it("follows a change of Public profile, in its Base resume's theme (#88)", async () => {
    await changePublicResume({ on: true });
    expect(await text(await get())).toContain("Backend engineer");
    await saveProfileSettings("second", { baseThemeId: "classic" });
    await changePublicResume({ profileId: "second" });
    expect(await text(await get())).toContain("Design engineer");
    expect(await text(await get())).toMatch(/^%PDF classic /);
  });

  it("says it's being prepared, and never renders for a Visitor, when it's on but nothing is stored", async () => {
    await saveSettings({ publicResume: true });
    const responses = await Promise.all(Array.from({ length: 5 }, () => get()));
    for (const response of responses) {
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("10");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ error: expect.stringContaining("being prepared") });
    }
    // One render is queued, to run in the background, however many Visitors came.
    expect(await prisma().job.count({ where: { type: "render-latest-resume" } })).toBe(1);
    expect(renderPdfWithPreview).not.toHaveBeenCalled();
  });

  it("answers as if it were off when the Public profile the Owner chose has been deleted, rather than serve another profile", async () => {
    await changePublicResume({ on: true, profileId: "second" });
    expect(await text(await get())).toContain("Design engineer");
    await prisma().profile.delete({ where: { id: "second" } });
    expect((await get()).status).toBe(404);
  });
});

describe("GET /api/public/resume: allowed sites", () => {
  beforeEach(async () => {
    await changePublicResume({ on: true });
    await saveSettings({ publicOrigins: [ME] });
  });

  it("answers a browser on an allowed site, naming that site in the CORS headers", async () => {
    const response = await get({ origin: ME });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(ME);
    expect(response.headers.get("vary")).toContain("Origin");
    expect(await text(response)).toMatch(/^%PDF /);
  });

  it("refuses a browser on any other site, and one with no site at all, without the PDF", async () => {
    for (const origin of ["https://evil.example", "http://me.example", "https://me.example.evil.example", "null"]) {
      const response = await get({ origin });
      expect(response.status, origin).toBe(403);
      expect(response.headers.get("access-control-allow-origin"), origin).toBeNull();
      expect(await text(response), origin).not.toContain("%PDF");
    }
  });

  it("serves a plain link, which sends no Origin, and the deployment's own pages", async () => {
    expect((await get()).status).toBe(200);
    const own = await get({ origin: "https://dossier.example" });
    expect(own.status).toBe(200);
  });

  it("answers an allowed site's preflight and refuses any other's", async () => {
    const preflight = (origin: string) => OPTIONS(request({ origin, "access-control-request-method": "GET" }, "OPTIONS"), undefined as never);
    // What the page asks to send doesn't widen it.
    const allowed = await OPTIONS(request({ origin: ME, "access-control-request-method": "GET", "access-control-request-headers": "x-anything, authorization" }, "OPTIONS"), undefined as never);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(ME);
    expect(allowed.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
    expect(allowed.headers.get("access-control-allow-headers")).toBe("Content-Type");
    const refused = await preflight("https://evil.example");
    expect(refused.status).toBe(403);
    expect(refused.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("allows no site at all until the Owner adds one", async () => {
    await saveSettings({ publicOrigins: [] });
    expect((await get({ origin: ME })).status).toBe(403);
  });
});

describe("GET /api/public/resume: framing (#21)", () => {
  beforeEach(async () => {
    await changePublicResume({ on: true });
  });

  it("may be framed by this deployment's own pages alone until the Owner allows a site", async () => {
    const response = await get();
    expect(response.headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
    expect(response.headers.get("x-frame-options")).toBeNull();
  });

  it("may be framed by exactly the Allowed sites, and by no other", async () => {
    await saveSettings({ publicOrigins: [ME, "http://localhost:4000"] });
    const response = await get({ origin: ME });
    expect(response.headers.get("content-security-policy")).toBe("frame-ancestors 'self' https://me.example http://localhost:4000");
    // The same for a plain link or a frame, which send no Origin.
    expect((await get()).headers.get("content-security-policy")).toBe("frame-ancestors 'self' https://me.example http://localhost:4000");
  });

  it("writes a stored value that isn't a plain origin out of the policy", async () => {
    await saveSettings({ publicOrigins: [ME, "https://evil.example; script-src *"] });
    expect((await get()).headers.get("content-security-policy")).toBe("frame-ancestors 'self' https://me.example");
  });

  it("sends no policy with an answer that isn't the PDF's to give: off, or a refused site", async () => {
    await saveSettings({ publicOrigins: [ME] });
    expect((await get({ origin: "https://evil.example" })).headers.get("content-security-policy")).toBeNull();
    await changePublicResume({ on: false });
    expect((await get()).headers.get("content-security-policy")).toBeNull();
  });
});

