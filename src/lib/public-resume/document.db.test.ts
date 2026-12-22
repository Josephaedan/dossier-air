import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { loadProfile } from "@/lib/profile-data";
import { saveProfileSettings } from "@/lib/profiles";
import { EMPTY_SELECTION, hideBullet, hideItems, moveItems } from "@/lib/resume-selection";
import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase } from "@/test/db";

import { seedBuiltIns } from "../../../prisma/seed/built-ins";

import { loadPublicResumeDocument } from "./document";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});

const prisma = () => db.client!;

beforeEach(async () => {
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  await prisma().profile.update({ where: { id: "first" }, data: { name: "Backend", headline: "Backend engineer" } });
  await prisma().profile.create({ data: { id: "second", name: "Design", sort: 1, headline: "Design engineer" } });
  await prisma().profileField.createMany({
    data: [
      { key: "name", value: "Jane Doe" },
      { key: "email", value: "jane@example.com" },
      { key: "phone", value: "+31 6 1234 5678" },
      { key: "address", value: "12 Canal Street" },
      { key: "city", value: "Utrecht" },
    ],
  });
});
afterAll(() => prisma().$disconnect());

describe("the Public resume's document (#15)", () => {
  it("is the first profile with the phone number and street address left out, until the Owner chooses otherwise", async () => {
    const { profile } = await loadPublicResumeDocument();
    expect(profile.basics).toMatchObject({ name: "Jane Doe", headline: "Backend engineer", email: "jane@example.com", city: "Utrecht", phone: "", address: "" });
  });

  it("is made from the Public profile the Owner chose", async () => {
    await saveSettings({ publicProfileId: "second" });
    expect((await loadPublicResumeDocument()).profile.basics.headline).toBe("Design engineer");
  });

  it("is never made from another profile when the Public profile no longer exists", async () => {
    await saveSettings({ publicProfileId: "deleted-long-ago" });
    await expect(loadPublicResumeDocument()).rejects.toThrow("The Public profile no longer exists.");
  });

  it("shows the phone number and street address when they're Public fields", async () => {
    await saveSettings({ publicFields: { email: true, phone: true, address: true, location: true, links: true } });
    expect((await loadPublicResumeDocument()).profile.basics).toMatchObject({ phone: "+31 6 1234 5678", address: "12 Canal Street" });
  });

  it("is the Public profile's Base resume: its theme, its items and their order, but never references (#88)", async () => {
    await prisma().experience.createMany({ data: ["a", "b", "c"].map((id, sort) => ({ id, profileId: "first", role: id, sort, bullets: "One\nTwo" })) });
    const profile = await loadProfile("first");
    const keys = ["experience:c", "experience:b", "experience:a"];
    const selection = hideBullet(hideItems(moveItems(EMPTY_SELECTION, profile, "experience", keys), ["experience:b"]), profile, "experience:a", 0);
    await saveProfileSettings("first", { baseThemeId: "classic", baseSelection: selection });
    await saveSettings({ includeRefs: true });
    const document = await loadPublicResumeDocument();
    expect(document.theme.id).toBe("classic");
    expect(document.profile.experience.map(({ id, bullets }) => [id, bullets])).toEqual([["c", "One\nTwo"], ["a", "Two"]]);
    expect(document.includeReferences).toBe(false);
  });

  it("falls back to the first built-in theme when the Base resume's no longer exists", async () => {
    await saveProfileSettings("first", { baseThemeId: "gone" });
    expect((await loadPublicResumeDocument()).theme.id).toBe("editorial");
  });
});
