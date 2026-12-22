import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cancelJob } from "@/lib/jobs/runner";
import { renderPdfWithPreview } from "@/lib/pdf/render";
import { latestResumeTiming } from "@/lib/public-resume/render-job";
import { changePublicResume } from "@/lib/public-resume/settings";
import { saveSettings } from "@/lib/settings-data";
import { testBlobStore } from "@/test/blob";
import { createTestClient, resetDatabase } from "@/test/db";

import { seedBuiltIns } from "../../../../../../prisma/seed/built-ins";

import { GET, OPTIONS } from "./route";

// The picture of the Latest resume's first page (#21), end to end but for
// Chromium: it's served from the Blob store like the PDF, by the same rules.
const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));
// A PNG's signature, then which render it came from.
let renders = 0;
vi.mock("@/lib/pdf/render", () => ({
  renderPdfWithPreview: vi.fn(async () => {
    const n = ++renders;
    return { pdf: new TextEncoder().encode(`%PDF #${n}`), preview: new Uint8Array([137, 80, 78, 71, n]) };
  }),
}));

const prisma = () => db.client!;
const ME = "https://me.example";
const request = (headers: Record<string, string> = {}, method = "GET") =>
  new Request("https://dossier.example/api/public/resume/preview", { method, headers: { host: "dossier.example", ...headers } });
const get = (headers?: Record<string, string>) => GET(request(headers), undefined as never);
const bytes = async (response: Response) => [...new Uint8Array(await response.arrayBuffer())];

beforeEach(async () => {
  renders = 0;
  // A job queued for a Visitor waits, so a test sees it queued and not rendered.
  latestResumeTiming.ms = 60_000;
  vi.mocked(renderPdfWithPreview).mockClear();
  testBlobStore.clear();
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  await prisma().profile.create({ data: { id: "second", name: "Design", sort: 1 } });
});
afterEach(async () => {
  for (const { id } of await prisma().job.findMany({ select: { id: true } })) await cancelJob(id);
});
afterAll(() => prisma().$disconnect());

describe("GET /api/public/resume/preview: off or on", () => {
  it("answers as if it didn't exist while the Public resume is off, for any caller", async () => {
    await testBlobStore.put("public/latest-resume.png", new Uint8Array([137, 80, 78, 71]));
    for (const response of [await get(), await get({ origin: ME }), await OPTIONS(request({ origin: ME, "access-control-request-method": "GET" }, "OPTIONS"), undefined as never)]) {
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("");
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  it("serves the stored PNG, cacheable for a minute, once the Owner turns the Public resume on", async () => {
    await changePublicResume({ on: true });
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
    expect(await bytes(response)).toEqual([137, 80, 78, 71, 1]);
  });

  it("follows a re-render of the Latest resume, and goes back to 404 when it's turned off", async () => {
    await changePublicResume({ on: true });
    await changePublicResume({ fields: { email: false, phone: false, address: false, location: true, links: true } });
    expect(await bytes(await get())).toEqual([137, 80, 78, 71, 2]);
    await changePublicResume({ on: false });
    expect((await get()).status).toBe(404);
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
    // One render is queued, to run in the background, however many Visitors came, whichever address they asked.
    expect(await prisma().job.count({ where: { type: "render-latest-resume" } })).toBe(1);
    expect(renderPdfWithPreview).not.toHaveBeenCalled();
  });

  it("answers as if it were off when the Public profile the Owner chose has been deleted", async () => {
    await changePublicResume({ on: true, profileId: "second" });
    expect((await get()).status).toBe(200);
    await prisma().profile.delete({ where: { id: "second" } });
    expect((await get()).status).toBe(404);
  });
});

describe("GET /api/public/resume/preview: allowed sites", () => {
  beforeEach(async () => {
    await changePublicResume({ on: true });
    await saveSettings({ publicOrigins: [ME] });
  });

  it("answers a browser on an allowed site, naming that site in the CORS headers", async () => {
    const response = await get({ origin: ME });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(ME);
    expect(response.headers.get("vary")).toContain("Origin");
  });

  it("refuses a script on any other site, without the picture", async () => {
    for (const origin of ["https://evil.example", "http://me.example", "https://me.example.evil.example", "null"]) {
      const response = await get({ origin });
      expect(response.status, origin).toBe(403);
      expect(response.headers.get("access-control-allow-origin"), origin).toBeNull();
      expect(response.headers.get("content-type"), origin).not.toBe("image/png");
    }
  });

  it("serves an <img>, which sends no Origin, and the deployment's own pages", async () => {
    expect((await get()).status).toBe(200);
    expect((await get({ origin: "https://dossier.example" })).status).toBe(200);
  });

  it("answers an allowed site's preflight and refuses any other's", async () => {
    const preflight = (origin: string) => OPTIONS(request({ origin, "access-control-request-method": "GET" }, "OPTIONS"), undefined as never);
    const allowed = await preflight(ME);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(ME);
    expect(allowed.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
    expect((await preflight("https://evil.example")).status).toBe(403);
  });
});
