import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getSession } from "@/lib/auth/session";
import { DEFAULT_EMBED_APPEARANCE } from "@/lib/public-resume/embed-appearance";
import { loadSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase } from "@/test/db";

import { saveEmbedAppearance } from "./embed-actions";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => ({ persistent: false, issuedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) })),
}));

const prisma = () => db.client!;
const custom = { mode: "custom", accent: "#38bdf8", background: "#111318", text: "#f3f4f6", font: "serif", radius: 16 } as const;

beforeEach(async () => {
  await resetDatabase(prisma());
});
afterAll(() => prisma().$disconnect());

describe("Embed → Appearance (#21 review)", () => {
  it("saves the appearance in Settings and says so", async () => {
    expect(await saveEmbedAppearance(custom)).toEqual({ ok: true, data: custom, toast: "Appearance saved." });
    expect((await loadSettings()).embedAppearance).toEqual(custom);
  });

  it("saves Match my site, which is how the Owner goes back to it", async () => {
    await saveEmbedAppearance(custom);
    expect(await saveEmbedAppearance({ ...custom, mode: "match" })).toMatchObject({ ok: true });
    expect((await loadSettings()).embedAppearance).toMatchObject({ mode: "match" });
  });

  it("writes colours as lower-case six-digit hex", async () => {
    const result = await saveEmbedAppearance({ ...custom, accent: "#ABC" });
    expect(result).toMatchObject({ ok: true, data: { accent: "#aabbcc" } });
    expect((await loadSettings()).embedAppearance.accent).toBe("#aabbcc");
  });

  it("refuses anything but hex colours, fonts from the list and a radius from 0 to 24, and saves nothing", async () => {
    const refused = [
      { ...custom, accent: "red" },
      { ...custom, background: "#fff; background: url(//evil.example)" },
      { ...custom, text: "var(--x)" },
      { ...custom, font: "Comic Sans MS" },
      { ...custom, font: "serif; background:red" },
      { ...custom, radius: 25 },
      { ...custom, radius: -1 },
      { ...custom, radius: 1.5 },
      { ...custom, mode: "evil" },
    ];
    for (const input of refused) expect(await saveEmbedAppearance(input as never)).toMatchObject({ ok: false });
    const bad = await saveEmbedAppearance({ ...custom, accent: "red" } as never);
    expect(bad).toMatchObject({ ok: false, fieldErrors: { accent: expect.any(Array) } });
    expect((await loadSettings()).embedAppearance).toEqual(DEFAULT_EMBED_APPEARANCE);
  });

  it("needs a signed-in Owner", async () => {
    vi.mocked(getSession).mockResolvedValueOnce(null);
    expect(await saveEmbedAppearance(custom)).toMatchObject({ ok: false });
    expect((await loadSettings()).embedAppearance).toEqual(DEFAULT_EMBED_APPEARANCE);
  });
});
