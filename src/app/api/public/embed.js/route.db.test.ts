import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { PRIVACY_NOTICE } from "@/lib/public-resume/embed-script";
import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase } from "@/test/db";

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
  new Request("https://dossier.example/api/public/embed.js", { method, headers: { host: "dossier.example", ...headers } });
const get = (headers?: Record<string, string>) => GET(request(headers), undefined as never);
const options = (headers?: Record<string, string>) => OPTIONS(request(headers, "OPTIONS"), undefined as never);

beforeEach(async () => {
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
});

afterAll(() => prisma().$disconnect());

describe("GET /api/public/embed.js", () => {
  it("answers 404 with empty body while the Public resume is off", async () => {
    for (const response of [await get(), await get({ origin: ME }), await options({ origin: ME, "access-control-request-method": "GET" })]) {
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("");
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  it("answers 404 when the chosen Public profile has been deleted", async () => {
    await prisma().profile.create({ data: { id: "second", name: "Design", sort: 1 } });
    await saveSettings({ publicResume: true, publicProfileId: "second" });
    expect((await get()).status).toBe(200);

    await prisma().profile.delete({ where: { id: "second" } });
    expect((await get()).status).toBe(404);
  });

  it("serves the self-contained JavaScript embed with cache headers when Public resume is on", async () => {
    await saveSettings({ publicResume: true });
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
    // Short, and revalidated by ETag, so a saved appearance shows within a minute (#21).
    expect(response.headers.get("cache-control")).toBe("public, max-age=60, must-revalidate");
    expect(response.headers.get("etag")).toMatch(/^"[A-Za-z0-9_-]{20,}"$/);

    const script = await response.text();
    expect(script).toContain('"use strict"');
    expect(script).toContain("https://dossier.example");
    expect(script).toContain(PRIVACY_NOTICE);
    expect(() => new Function(script)).not.toThrow();
  });

  it("serves Match my site until the Owner chooses a Custom look, then serves that (#21)", async () => {
    await saveSettings({ publicResume: true });
    expect(await (await get()).text()).toContain('var APPEARANCE = {"mode":"match"};');

    await saveSettings({ embedAppearance: { mode: "custom", accent: "#38bdf8", background: "#111318", text: "#f3f4f6", font: "serif", radius: 16 } });
    const script = await (await get()).text();
    expect(script).toContain('"mode":"custom","accent":"#38bdf8","background":"#111318","text":"#f3f4f6"');
    expect(script).toContain('"radius":16');
    expect(script).toContain("Georgia");
    expect(script).toContain("var PREVIEW = false;");
    expect(() => new Function(script)).not.toThrow();
  });

  it("serves only validated appearance, even when the stored value was damaged or hostile (#21)", async () => {
    await saveSettings({ publicResume: true });
    await prisma().setting.create({
      data: { key: "embedAppearance", value: JSON.stringify({ mode: "custom", accent: "red;}</style><script>alert(1)</script>", background: "url(//evil.example)", text: "#fff", font: "x}", radius: 999 }) },
    });
    const script = await (await get()).text();
    expect(script).not.toContain("alert(1)");
    expect(script).not.toContain("evil.example");
    expect(script).toContain('"accent":"#1f4e5f"');
    expect(script).toContain('"fontStack":null');
    expect(() => new Function(script)).not.toThrow();
  });

  it("answers a repeat request with 304 while nothing changed, and with the new script once the appearance does (#21)", async () => {
    await saveSettings({ publicResume: true, publicOrigins: [ME] });
    const first = await get({ origin: ME });
    const etag = first.headers.get("etag")!;

    const again = await get({ origin: ME, "if-none-match": etag });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
    expect(again.headers.get("etag")).toBe(etag);
    expect(again.headers.get("cache-control")).toBe("public, max-age=60, must-revalidate");
    // The CORS headers still say who may use it.
    expect(again.headers.get("access-control-allow-origin")).toBe(ME);
    // Proxies may weaken the tag or send several.
    expect((await get({ "if-none-match": `W/${etag}` })).status).toBe(304);
    expect((await get({ "if-none-match": `"other", ${etag}` })).status).toBe(304);
    expect((await get({ "if-none-match": '"other"' })).status).toBe(200);

    await saveSettings({ embedAppearance: { mode: "custom", accent: "#38bdf8", background: "#111318", text: "#f3f4f6", font: "mono", radius: 4 } });
    const changed = await get({ origin: ME, "if-none-match": etag });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(etag);
  });

  it("enforces Allowed sites CORS and responds to OPTIONS preflight", async () => {
    await saveSettings({ publicResume: true, publicOrigins: [ME] });

    const allowed = await get({ origin: ME });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(ME);
    expect(allowed.headers.get("vary")).toContain("Origin");

    const sameOrigin = await get({ origin: "https://dossier.example" });
    expect(sameOrigin.status).toBe(200);

    const refused = await get({ origin: "https://evil.example" });
    expect(refused.status).toBe(403);
    expect(refused.headers.get("access-control-allow-origin")).toBeNull();

    const preflight = await options({ origin: ME, "access-control-request-method": "GET" });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(ME);
    expect(preflight.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");

    const refusedPreflight = await options({ origin: "https://evil.example", "access-control-request-method": "GET" });
    expect(refusedPreflight.status).toBe(403);
  });
});
