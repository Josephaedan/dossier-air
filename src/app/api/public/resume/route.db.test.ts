import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { loadPublicResumeDocument } from "@/lib/public-resume/document";
import { changePublicResume } from "@/lib/public-resume/settings";
import { saveSettings } from "@/lib/settings-data";
import { testBlobStore } from "@/test/blob";
import { createTestClient, resetDatabase } from "@/test/db";

import { seedBuiltIns } from "../../../../../prisma/seed/built-ins";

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
  renderPdf: vi.fn(async () => {
    const { profile, theme } = await loadPublicResumeDocument();
    return new TextEncoder().encode(`%PDF ${theme.id} ${JSON.stringify(profile.basics)}`);
  }),
}));

const prisma = () => db.client!;
const ME = "https://me.example";
const request = (headers: Record<string, string> = {}, method = "GET") =>
  new Request("https://dossier.example/api/public/resume", { method, headers: { host: "dossier.example", ...headers } });
const get = (headers?: Record<string, string>) => GET(request(headers), undefined as never);
const text = async (response: Response) => new TextDecoder().decode(new Uint8Array(await response.arrayBuffer()));

beforeEach(async () => {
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

  it("follows a change of Public profile and of Visitor theme", async () => {
    await changePublicResume({ on: true });
    expect(await text(await get())).toContain("Backend engineer");
    await changePublicResume({ profileId: "second" });
    expect(await text(await get())).toContain("Design engineer");
    await changePublicResume({ themeId: "classic" });
    expect(await text(await get())).toMatch(/^%PDF classic /);
  });

  it("renders it on the spot when it's on but nothing is stored", async () => {
    await saveSettings({ publicResume: true });
    expect(await text(await get())).toMatch(/^%PDF editorial /);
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
    const allowed = await preflight(ME);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(ME);
    expect(allowed.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
    const refused = await preflight("https://evil.example");
    expect(refused.status).toBe(403);
    expect(refused.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("allows no site at all until the Owner adds one", async () => {
    await saveSettings({ publicOrigins: [] });
    expect((await get({ origin: ME })).status).toBe(403);
  });
});
