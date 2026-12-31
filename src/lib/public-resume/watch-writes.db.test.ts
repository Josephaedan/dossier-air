import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { withoutProposals } from "@/lib/content-source/suppress";

import { watchProfileWrites } from "./watch-writes";

// The one seam where every write to what a resume is made from is noticed (#15, #28).
const written = vi.hoisted(() => ({
  calls: 0,
  fail: false,
  webhookCalls: 0,
  webhookProfileIds: [] as (string | undefined)[],
  webhookFail: false,
}));
vi.mock("./queue", () => ({
  onProfileWrite: async () => {
    written.calls += 1;
    if (written.fail) throw new Error("queue is down");
  },
}));
vi.mock("./webhook-job", () => ({
  onPublicProfileChanged: async (profileId?: string) => {
    written.webhookCalls += 1;
    written.webhookProfileIds.push(profileId);
    if (written.webhookFail) throw new Error("webhook queue is down");
  },
}));
const proposed = vi.hoisted(() => ({ calls: [] as { model: string; operation: string; profileId?: string }[], batches: 0, fail: false }));
vi.mock("@/lib/content-source/proposal-hook", () => ({
  onProposalWrites: async (writes: { model: string; operation: string; profileId?: string }[]) => {
    proposed.batches += 1;
    for (const write of writes) proposed.calls.push({ model: write.model, operation: write.operation, profileId: write.profileId });
    if (proposed.fail) throw new Error("proposals are down");
  },
}));
vi.mock("@/lib/log", () => ({ logServerError: vi.fn(), logServerWarning: vi.fn() }));

const raw = createTestClient();
const prisma = watchProfileWrites(raw);

beforeEach(async () => {
  written.calls = 0;
  written.fail = false;
  written.webhookCalls = 0;
  written.webhookProfileIds = [];
  written.webhookFail = false;
  proposed.calls = [];
  proposed.batches = 0;
  proposed.fail = false;
  await resetDatabase(raw);
});
afterAll(() => raw.$disconnect());

describe("watchProfileWrites (#15)", () => {
  it("notices every kind of write to the profile's content", async () => {
    const skill = await prisma.skill.create({ data: { profileId: TEST_PROFILE_ID, name: "Figma" } });
    await prisma.skill.update({ where: { id: skill.id }, data: { name: "Sketch" } });
    await prisma.skill.updateMany({ data: { group: "Tools" } });
    await prisma.skill.upsert({ where: { id: "nope" }, create: { profileId: TEST_PROFILE_ID, name: "Axure" }, update: {} });
    await prisma.skill.delete({ where: { id: skill.id } });
    await prisma.skill.deleteMany();
    await prisma.profileField.create({ data: { key: "phone", value: "1" } });
    await prisma.profile.update({ where: { id: TEST_PROFILE_ID }, data: { headline: "Lead" } });
    await prisma.experience.createMany({ data: [{ profileId: TEST_PROFILE_ID, role: "A", company: "B" }] });
    expect(written.calls).toBe(9);
    expect(written.webhookCalls).toBe(9);
    expect(written.webhookProfileIds).toEqual([
      TEST_PROFILE_ID,
      TEST_PROFILE_ID,
      undefined,
      TEST_PROFILE_ID,
      TEST_PROFILE_ID,
      undefined,
      undefined,
      TEST_PROFILE_ID,
      TEST_PROFILE_ID,
    ]);
  });

  it("ignores reads, and writes to things a resume isn't made from", async () => {
    await prisma.skill.findMany();
    await prisma.profile.findFirst();
    await prisma.setting.create({ data: { key: "paper", value: "LETTER" } });
    await prisma.job.create({ data: { type: "x", input: {} } });
    await prisma.fact.create({ data: { text: "I like tests" } });
    expect(written.calls).toBe(0);
    expect(written.webhookCalls).toBe(0);
  });

  it("notices Theme and Reference writes for the Latest resume, but not for Portfolio webhooks (#28)", async () => {
    await prisma.theme.create({
      data: { name: "Custom", headFont: "NEWSREADER", bodyFont: "INTER", accent: "#123456" },
    });
    await prisma.reference.create({
      data: { profileId: TEST_PROFILE_ID, name: "Ada Lovelace" },
    });
    expect(written.calls).toBe(2);
    expect(written.webhookCalls).toBe(0);
  });

  it("notices a write made inside a transaction", async () => {
    await prisma.$transaction(async (tx) => {
      await tx.skill.create({ data: { profileId: TEST_PROFILE_ID, name: "Figma" } });
    });
    expect(written.calls).toBe(1);
    expect(written.webhookCalls).toBe(1);
  });

  it("follows up a transaction's writes once, after it commits (#84)", async () => {
    await prisma.$transaction(async (tx) => {
      const skill = await tx.skill.create({ data: { profileId: TEST_PROFILE_ID, name: "Figma" } });
      const role = await tx.experience.create({ data: { profileId: TEST_PROFILE_ID, role: "A", company: "B" } });
      await tx.experience.update({ where: { id: role.id }, data: { skills: { create: { skillId: skill.id } } } });
      expect([written.calls, written.webhookCalls, proposed.batches]).toEqual([0, 0, 0]);
    });
    expect([written.calls, written.webhookCalls, proposed.batches]).toEqual([1, 1, 1]);
    expect(proposed.calls.map((call) => `${call.model}.${call.operation}`)).toEqual(["Skill.create", "Experience.create", "Experience.update"]);
  });

  it("does the same for a list of writes", async () => {
    await prisma.$transaction([
      prisma.skill.create({ data: { profileId: TEST_PROFILE_ID, name: "Figma" } }),
      prisma.skill.create({ data: { profileId: TEST_PROFILE_ID, name: "Sketch" } }),
    ]);
    expect([written.calls, written.webhookCalls, proposed.batches]).toEqual([1, 1, 1]);
  });

  it("follows up nothing when the transaction is rolled back (#84)", async () => {
    const failing = prisma.$transaction(async (tx) => {
      await tx.skill.create({ data: { profileId: TEST_PROFILE_ID, name: "Figma" } });
      throw new Error("no");
    });
    await expect(failing).rejects.toThrow("no");
    expect([written.calls, written.webhookCalls, proposed.batches]).toEqual([0, 0, 0]);
    expect(await raw.skill.count()).toBe(0);
  });

  it("leaves out writes that aren't the Owner's edits, wherever the transaction starts (#24)", async () => {
    await prisma.$transaction((tx) => withoutProposals(async () => void (await tx.skill.create({ data: { profileId: TEST_PROFILE_ID, name: "Figma" } }))));
    expect(proposed.calls).toEqual([]);
    expect(written.calls).toBe(1);
  });

  it("never fails the write when noticing it fails", async () => {
    written.fail = true;
    written.webhookFail = true;
    await expect(prisma.skill.create({ data: { profileId: TEST_PROFILE_ID, name: "Figma" } })).resolves.toMatchObject({ name: "Figma" });
    expect(await raw.skill.count()).toBe(1);
  });

  it("tells the Proposed changes hook about writes to Portfolio content, and no others (#24)", async () => {
    const skill = await prisma.skill.create({ data: { profileId: TEST_PROFILE_ID, name: "Figma" } });
    const role = await prisma.experience.create({ data: { profileId: TEST_PROFILE_ID, role: "A", company: "B" } });
    await prisma.experienceSkill.create({ data: { experienceId: role.id, skillId: skill.id } });
    await prisma.experience.update({ where: { id: role.id }, data: { role: "C" } });
    await prisma.reference.create({ data: { profileId: TEST_PROFILE_ID, name: "Ada" } });
    await prisma.language.create({ data: { name: "Dutch", level: "NATIVE" } });
    await prisma.profile.update({ where: { id: TEST_PROFILE_ID }, data: { headline: "Lead" } });
    expect(proposed.calls).toEqual([
      { model: "Skill", operation: "create", profileId: TEST_PROFILE_ID },
      { model: "Experience", operation: "create", profileId: TEST_PROFILE_ID },
      { model: "ExperienceSkill", operation: "create", profileId: undefined },
      { model: "Experience", operation: "update", profileId: TEST_PROFILE_ID },
    ]);
  });

  it("never fails the write when noting a Proposed change fails (#24)", async () => {
    proposed.fail = true;
    await expect(prisma.experience.create({ data: { profileId: TEST_PROFILE_ID, role: "A", company: "B" } })).resolves.toMatchObject({ role: "A" });
  });
});
