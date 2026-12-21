import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Extracted } from "@/lib/application-data";
import { countUnseenLeads, recordLead } from "@/lib/leads-data";
import { createTestClient, resetDatabase } from "@/test/db";

import { markAllLeadsSeen, removeLead, turnLeadIntoApplication } from "./actions";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => ({ user: "owner" })),
  verifySession: vi.fn(async () => undefined),
}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

const prisma = () => db.client!;

const sampleExtracted = (company: string): Extracted => ({
  title: `Engineer · ${company}`,
  company,
  role: "Engineer",
  location: "Berlin",
  mode: "Remote",
  salary: null,
  deadline: "2027-02-01",
  requirements: [],
  asksForReferences: false,
  language: "English",
});

beforeEach(async () => {
  await resetDatabase(prisma());
});

afterAll(async () => {
  await prisma().$disconnect();
});

describe("leads Server Actions (#20)", () => {
  it("turns a Lead into a Draft Application and maps a missing Lead to a clean error", async () => {
    const missing = await turnLeadIntoApplication({ id: "missing-id" });
    expect(missing).toEqual({ ok: false, error: "That lead no longer exists." });

    const lead = await recordLead(
      { postingText: "Build things", extracted: sampleExtracted("Northwind"), extractedWith: "e@1", match: null, matchedWith: null },
      new Date("2026-12-21T12:00:00Z"),
      prisma(),
    );

    const converted = await turnLeadIntoApplication({ id: lead.id });
    expect(converted.ok).toBe(true);
    if (!converted.ok) throw new Error("Expected ok");
    expect(converted.data.created).toBe(true);
    expect(converted.toast).toBe("Turned into a draft application.");

    const again = await turnLeadIntoApplication({ id: lead.id });
    expect(again).toMatchObject({ ok: true, data: { applicationId: converted.data.applicationId, created: false } });
  });

  it("deletes an existing Lead and returns a clean error when the Lead is missing", async () => {
    const missing = await removeLead({ id: "missing-id" });
    expect(missing).toEqual({ ok: false, error: "That lead no longer exists." });

    const lead = await recordLead(
      { postingText: "Delete me", extracted: sampleExtracted("GoneCo"), extractedWith: "e@1", match: null, matchedWith: null },
      new Date("2026-12-21T12:00:00Z"),
      prisma(),
    );

    const deleted = await removeLead({ id: lead.id });
    expect(deleted).toMatchObject({ ok: true, data: { id: lead.id }, toast: "Lead deleted." });
    expect(await prisma().lead.findUnique({ where: { id: lead.id } })).toBeNull();
  });

  it("marks only the provided Lead ids as seen, leaving newer Leads unseen", async () => {
    const shown = await recordLead(
      { postingText: "Shown", extracted: sampleExtracted("Alpha"), extractedWith: "e@1", match: null, matchedWith: null },
      new Date("2026-12-21T10:00:00Z"),
      prisma(),
    );
    const newer = await recordLead(
      { postingText: "Arrived after render", extracted: sampleExtracted("Beta"), extractedWith: "e@1", match: null, matchedWith: null },
      new Date("2026-12-21T10:05:00Z"),
      prisma(),
    );

    const res = await markAllLeadsSeen({ ids: [shown.id] });
    expect(res).toMatchObject({ ok: true, data: { count: 1 } });
    expect(await countUnseenLeads(prisma())).toBe(1);
    expect((await prisma().lead.findUniqueOrThrow({ where: { id: shown.id } })).seenAt).not.toBeNull();
    expect((await prisma().lead.findUniqueOrThrow({ where: { id: newer.id } })).seenAt).toBeNull();
  });
});
