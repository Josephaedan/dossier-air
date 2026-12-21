import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase } from "@/test/db";
import { jsonResumeSchema } from "@/test/json-resume-schema";

import { seedBuiltIns } from "../../../../../prisma/seed/built-ins";

import { GET, OPTIONS } from "./route";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));

const prisma = () => db.client!;
const ME = "https://me.example";
const request = (headers: Record<string, string> = {}, method = "GET") =>
  new Request("https://dossier.example/api/public/profile", { method, headers: { host: "dossier.example", ...headers } });
const get = (headers?: Record<string, string>) => GET(request(headers), undefined as never);
const options = (headers?: Record<string, string>) => OPTIONS(request(headers, "OPTIONS"), undefined as never);

beforeEach(async () => {
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  await prisma().profile.update({
    where: { id: "first" },
    data: { headline: "Backend engineer", summary: "Builds resilient APIs." },
  });
  await prisma().profile.create({
    data: { id: "second", name: "Design", sort: 1, headline: "Design engineer", summary: "Crafts interfaces." },
  });
  await prisma().profileField.createMany({
    data: [
      { key: "name", value: "Jane Doe" },
      { key: "email", value: "jane@example.com" },
      { key: "phone", value: "+31 6 1234 5678" },
      { key: "address", value: "12 Canal Street" },
      { key: "city", value: "Amsterdam" },
      { key: "country", value: "Netherlands" },
      { key: "dob", value: "1990-04-02" },
      { key: "showAge", value: "true" },
      { key: "links", value: JSON.stringify([{ label: "Website", url: "https://jane.example" }, { label: "GitHub", url: "https://github.com/jane" }]) },
    ],
  });
  const ts = await prisma().skill.create({ data: { profileId: "first", name: "TypeScript", group: "Languages" } });
  await prisma().experience.create({
    data: {
      profileId: "first",
      role: "Staff Engineer",
      company: "Acme",
      location: "Amsterdam",
      descriptor: "Payments platform",
      startYear: 2022,
      startMonth: 3,
      current: true,
      bullets: "Scaled API throughput\nMentored 6 engineers",
      skills: { create: [{ skillId: ts.id }] },
    },
  });
  await prisma().reference.create({
    data: { profileId: "first", name: "Private Referee", relation: "Manager", company: "OldCo", email: "ref@old.example", phone: "+1 555 0100" },
  });
  await prisma().fact.create({ data: { text: "Private AI-only note" } });
});

afterAll(() => prisma().$disconnect());

describe("GET /api/public/profile: off or on", () => {
  it("answers 404 with empty body and no CORS header while the Public resume is off", async () => {
    for (const response of [await get(), await get({ origin: ME }), await options({ origin: ME, "access-control-request-method": "GET" })]) {
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("");
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  it("returns valid JSON Resume once the Public resume is turned on", async () => {
    await saveSettings({ publicResume: true });
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("vary")).toContain("Origin");

    const parsed = jsonResumeSchema.parse(await response.json());
    expect(parsed.basics?.name).toBe("Jane Doe");
    expect(parsed.basics?.label).toBe("Backend engineer");
    expect(parsed.basics?.location).toEqual({ city: "Amsterdam", countryCode: "NL" });
    expect(parsed.basics?.url).toBe("https://jane.example/");
    expect(parsed.basics?.profiles).toEqual([{ network: "GitHub", url: "https://github.com/jane" }]);
    expect(parsed.work?.[0]?.name).toBe("Acme");
    expect(parsed["x-dossier-air"]?.work).toEqual([{ index: 0, skills: ["TypeScript"] }]);
  });

  it("answers 404 when turned off again or when the chosen Public profile is deleted", async () => {
    await saveSettings({ publicResume: true, publicProfileId: "second" });
    expect((await get()).status).toBe(200);

    await prisma().profile.delete({ where: { id: "second" } });
    expect((await get()).status).toBe(404);

    await saveSettings({ publicResume: false, publicProfileId: null });
    expect((await get()).status).toBe(404);
  });
});

describe("GET /api/public/profile: Public fields and profile selection", () => {
  beforeEach(async () => {
    await saveSettings({ publicResume: true });
  });

  it("hides phone, address, dob, references, and facts by default and follows Public fields toggles", async () => {
    const rawDefault = await (await get()).text();
    const parsedDefault = jsonResumeSchema.parse(JSON.parse(rawDefault));
    expect(parsedDefault.basics?.email).toBe("jane@example.com");
    expect(parsedDefault.basics?.phone).toBeUndefined();
    expect(parsedDefault.basics?.location?.address).toBeUndefined();
    expect(rawDefault).not.toContain("+31 6 1234 5678");
    expect(rawDefault).not.toContain("12 Canal Street");
    expect(rawDefault).not.toContain("1990-04-02");
    expect(rawDefault).not.toContain("Private Referee");
    expect(rawDefault).not.toContain("Private AI-only note");

    await saveSettings({ publicFields: { email: false, phone: true, address: true, location: false, links: false } });
    const updated = jsonResumeSchema.parse(await (await get()).json());
    expect(updated.basics?.email).toBeUndefined();
    expect(updated.basics?.phone).toBe("+31 6 1234 5678");
    expect(updated.basics?.location).toEqual({ address: "12 Canal Street" });
    expect(updated.basics?.url).toBeUndefined();
    expect(updated.basics?.profiles).toBeUndefined();
  });

  it("serves the selected Public profile", async () => {
    expect((await (await get()).json()).basics.label).toBe("Backend engineer");
    await saveSettings({ publicProfileId: "second" });
    const parsed = jsonResumeSchema.parse(await (await get()).json());
    expect(parsed.basics?.label).toBe("Design engineer");
    expect(parsed.work).toBeUndefined();
  });
});

describe("GET /api/public/profile: caching and ETags", () => {
  beforeEach(async () => {
    await saveSettings({ publicResume: true, publicOrigins: [ME] });
  });

  it("returns Cache-Control and ETag, answers 304 on matching If-None-Match (including weak tag and *), and preserves CORS/Vary", async () => {
    const first = await get({ origin: ME });
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toMatch(/^"[A-Za-z0-9_-]+"$/);
    expect(first.headers.get("cache-control")).toBe("public, max-age=60, stale-while-revalidate=300");

    for (const ifNoneMatch of [etag!, `W/${etag!}`, ` "other", ${etag!} `, "*"]) {
      const cached = await get({ origin: ME, "if-none-match": ifNoneMatch });
      expect(cached.status, ifNoneMatch).toBe(304);
      expect(await cached.text(), ifNoneMatch).toBe("");
      expect(cached.headers.get("etag"), ifNoneMatch).toBe(etag);
      expect(cached.headers.get("cache-control"), ifNoneMatch).toBe("public, max-age=60, stale-while-revalidate=300");
      expect(cached.headers.get("vary"), ifNoneMatch).toContain("Origin");
      expect(cached.headers.get("access-control-allow-origin"), ifNoneMatch).toBe(ME);
    }
  });

  it("changes the ETag when the Public profile or Public fields change", async () => {
    const first = await get();
    const firstEtag = first.headers.get("etag")!;

    await prisma().profile.update({ where: { id: "first" }, data: { headline: "Principal engineer" } });
    const afterProfileEdit = await get({ "if-none-match": firstEtag });
    expect(afterProfileEdit.status).toBe(200);
    const secondEtag = afterProfileEdit.headers.get("etag")!;
    expect(secondEtag).not.toBe(firstEtag);
    expect((await afterProfileEdit.json()).basics.label).toBe("Principal engineer");

    await saveSettings({ publicFields: { email: false, phone: false, address: false, location: true, links: true } });
    const afterFieldEdit = await get({ "if-none-match": secondEtag });
    expect(afterFieldEdit.status).toBe(200);
    expect(afterFieldEdit.headers.get("etag")).not.toBe(secondEtag);
  });
});

describe("GET /api/public/profile: CORS / allowed sites", () => {
  beforeEach(async () => {
    await saveSettings({ publicResume: true, publicOrigins: [ME] });
  });

  it("allows no Origin (static site build-time fetch), same host, and allowed origins", async () => {
    const buildFetch = await get();
    expect(buildFetch.status).toBe(200);
    expect(buildFetch.headers.get("access-control-allow-origin")).toBeNull();
    expect(buildFetch.headers.get("vary")).toContain("Origin");

    const sameOrigin = await get({ origin: "https://dossier.example" });
    expect(sameOrigin.status).toBe(200);

    const allowed = await get({ origin: ME });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(ME);
    expect(allowed.headers.get("vary")).toContain("Origin");
  });

  it("refuses disallowed origins with 403 and handles OPTIONS preflight", async () => {
    for (const origin of ["https://evil.example", "http://me.example", "https://me.example.evil.example", "null"]) {
      const refused = await get({ origin });
      expect(refused.status, origin).toBe(403);
      expect(refused.headers.get("access-control-allow-origin"), origin).toBeNull();
      expect(refused.headers.get("vary"), origin).toContain("Origin");

      const refusedPreflight = await options({ origin, "access-control-request-method": "GET" });
      expect(refusedPreflight.status, origin).toBe(403);
      expect(refusedPreflight.headers.get("access-control-allow-origin"), origin).toBeNull();
    }

    const preflight = await options({ origin: ME, "access-control-request-method": "GET" });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(ME);
    expect(preflight.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
    expect(preflight.headers.get("vary")).toContain("Origin");
  });
});
