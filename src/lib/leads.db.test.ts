import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Extracted, Match } from "@/lib/application-data";
import { LEAD_RETENTION_DAYS, leadCompanyKey, leadDay, VISITOR_POSTING_NOTICE } from "@/lib/leads";
import {
  convertLeadToApplication,
  countUnseenLeads,
  deleteLead,
  listLeads,
  markLeadsSeen,
  pruneExpiredLeads,
  recordLead,
} from "@/lib/leads-data";
import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});

const prisma = () => db.client!;
const DAY_MS = 86_400_000;

const sampleExtracted = (overrides: Partial<Extracted> = {}): Extracted => ({
  title: "Senior Engineer · Northwind",
  company: "Northwind",
  role: "Senior Engineer",
  location: "Amsterdam",
  mode: "Hybrid",
  salary: "€80k–€95k",
  deadline: null,
  requirements: [{ text: "5+ years TypeScript", kind: "skill", skill: "TypeScript", years: null, language: null }],
  asksForReferences: false,
  language: "English",
  ...overrides,
});

const sampleMatch = (covered = true): Match => ({
  items: [
    {
      requirement: "5+ years TypeScript",
      result: covered ? "covered" : "gap",
      skill: null,
      experienceIds: [],
      note: covered ? "Senior Engineer at Acme" : null,
      mustHave: true,
      addable: covered ? null : "TypeScript",
    },
  ],
});

beforeEach(async () => {
  await resetDatabase(prisma());
});

afterAll(async () => {
  await prisma().$disconnect();
});

describe("leads helpers", () => {
  it("exports the exact retention window, visitor notice, UTC day and normalized company key", () => {
    expect(LEAD_RETENTION_DAYS).toBe(180);
    expect(VISITOR_POSTING_NOTICE).toBe(
      "Your job posting is shared with the resume owner so they know who is hiring. No personal details or IP address are stored.",
    );
    expect(leadDay(new Date("2026-12-21T23:59:59Z"))).toBe("2026-12-21");
    expect(leadDay(new Date("2026-12-22T00:00:00Z"))).toBe("2026-12-22");
    expect(leadCompanyKey("Northwind Inc.")).toBe("northwind");
    expect(leadCompanyKey("northwind")).toBe("northwind");
    expect(leadCompanyKey("  ")).toBe("");
  });
});

describe("leads database operations", () => {
  it("records a Lead with posting details, match and zero Visitor PII columns", async () => {
    const now = new Date("2026-12-21T12:00:00Z");
    const created = await recordLead(
      {
        postingText: "Senior Engineer at Northwind\n- 5+ years TypeScript",
        extracted: sampleExtracted(),
        extractedWith: "extract-posting@3",
        match: sampleMatch(true),
        matchedWith: "scorer@1",
      },
      now,
      prisma(),
    );

    expect(created.company).toBe("Northwind");
    expect(created.companyKey).toBe("northwind");
    expect(created.day).toBe("2026-12-21");
    expect(created.role).toBe("Senior Engineer");
    expect(created.title).toBe("Senior Engineer · Northwind");
    expect(created.location).toBe("Amsterdam");
    expect(created.mode).toBe("Hybrid");
    expect(created.salary).toBe("€80k–€95k");
    expect(created.postingText).toBe("Senior Engineer at Northwind\n- 5+ years TypeScript");
    expect(created.extractedWith).toBe("extract-posting@3");
    expect(created.matchedWith).toBe("scorer@1");
    expect(created.requests).toBe(1);
    expect(created.seenAt).toBeNull();
    expect(created.applicationId).toBeNull();

    const keys = Object.keys(created);
    for (const forbidden of ["ip", "ipAddress", "email", "visitorEmail", "name", "visitorName", "userAgent", "headers"]) {
      expect(keys).not.toContain(forbidden);
    }
  });

  it("folds requests for the same company on the same UTC day across casing and legal suffixes, resetting seenAt", async () => {
    const firstAt = new Date("2026-12-21T09:00:00Z");
    const secondAt = new Date("2026-12-21T15:30:00Z");

    const first = await recordLead(
      {
        postingText: "First posting",
        extracted: sampleExtracted({ company: "Northwind Inc.", role: "Backend Engineer", title: "Backend Engineer · Northwind Inc." }),
        extractedWith: "extract-posting@3",
        match: sampleMatch(false),
        matchedWith: "scorer@1",
      },
      firstAt,
      prisma(),
    );
    await markLeadsSeen([first.id], new Date("2026-12-21T10:00:00Z"), prisma());
    expect(await countUnseenLeads(prisma())).toBe(0);

    const folded = await recordLead(
      {
        postingText: "Updated posting",
        extracted: sampleExtracted({ company: "northwind", role: "Staff Engineer", title: "Staff Engineer · northwind", salary: "€110k" }),
        extractedWith: "extract-posting@4",
        match: sampleMatch(true),
        matchedWith: "scorer@2",
      },
      secondAt,
      prisma(),
    );

    expect(folded.id).toBe(first.id);
    expect(folded.requests).toBe(2);
    expect(folded.postingText).toBe("Updated posting");
    expect(folded.role).toBe("Staff Engineer");
    expect(folded.title).toBe("Staff Engineer · northwind");
    expect(folded.salary).toBe("€110k");
    expect(folded.extractedWith).toBe("extract-posting@4");
    expect(folded.matchedWith).toBe("scorer@2");
    expect(folded.seenAt).toBeNull();
    expect(folded.updatedAt.toISOString()).toBe(secondAt.toISOString());
    expect(await prisma().lead.count()).toBe(1);
    expect(await countUnseenLeads(prisma())).toBe(1);
  });

  it("keeps Leads separate for different UTC days, different companies, or empty company names", async () => {
    await recordLead(
      { postingText: "Day 1", extracted: sampleExtracted({ company: "Northwind" }), extractedWith: "e@1", match: null, matchedWith: null },
      new Date("2026-12-21T23:55:00Z"),
      prisma(),
    );
    await recordLead(
      { postingText: "Day 2", extracted: sampleExtracted({ company: "Northwind" }), extractedWith: "e@1", match: null, matchedWith: null },
      new Date("2026-12-22T00:05:00Z"),
      prisma(),
    );
    await recordLead(
      { postingText: "Other", extracted: sampleExtracted({ company: "Contoso" }), extractedWith: "e@1", match: null, matchedWith: null },
      new Date("2026-12-21T12:00:00Z"),
      prisma(),
    );
    await recordLead(
      { postingText: "Anon 1", extracted: sampleExtracted({ company: null }), extractedWith: "e@1", match: null, matchedWith: null },
      new Date("2026-12-21T12:00:00Z"),
      prisma(),
    );
    await recordLead(
      { postingText: "Anon 2", extracted: sampleExtracted({ company: "" }), extractedWith: "e@1", match: null, matchedWith: null },
      new Date("2026-12-21T12:05:00Z"),
      prisma(),
    );

    expect(await prisma().lead.count()).toBe(5);
  });

  it("lists Leads newest-updated first with parsed match summaries and marks unseen Leads seen", async () => {
    const older = await recordLead(
      { postingText: "Old", extracted: sampleExtracted({ company: "Alpha" }), extractedWith: "e@1", match: null, matchedWith: null },
      new Date("2026-12-20T12:00:00Z"),
      prisma(),
    );
    const newer = await recordLead(
      { postingText: "New", extracted: sampleExtracted({ company: "Beta" }), extractedWith: "e@1", match: sampleMatch(true), matchedWith: "s@1" },
      new Date("2026-12-21T12:00:00Z"),
      prisma(),
    );

    const listed = await listLeads(prisma());
    expect(listed.map((l) => l.id)).toEqual([newer.id, older.id]);
    expect(listed[0].matchSummary).toEqual({ band: "Strong fit", hit: 1, total: 1 });
    expect(listed[1].matchSummary).toBeNull();
    expect(await countUnseenLeads(prisma())).toBe(2);

    await markLeadsSeen(undefined, new Date("2026-12-21T13:00:00Z"), prisma());
    expect(await countUnseenLeads(prisma())).toBe(0);
  });

  it("converts a Lead into a Draft Application on the Public profile reusing extracted/match with zero AI calls, and is idempotent", async () => {
    const publicProfile = await prisma().profile.create({ data: { id: "public-one", name: "Public", sort: 1 } });
    await saveSettings({ publicResume: true, publicProfileId: publicProfile.id, defaultTone: "DIRECT", docLanguage: null });

    const lead = await recordLead(
      {
        postingText: "Senior Engineer at Northwind",
        extracted: sampleExtracted({ language: "Dutch" }),
        extractedWith: "extract-posting@3",
        match: sampleMatch(true),
        matchedWith: "scorer@1",
      },
      new Date("2026-12-21T12:00:00Z"),
      prisma(),
    );

    const first = await convertLeadToApplication(lead.id, prisma());
    expect(first.created).toBe(true);

    const app = await prisma().application.findUniqueOrThrow({ where: { id: first.applicationId } });
    expect(app.status).toBe("DRAFT");
    expect(app.profileId).toBe(publicProfile.id);
    expect(app.title).toBe("Senior Engineer · Northwind");
    expect(app.company).toBe("Northwind");
    expect(app.role).toBe("Senior Engineer");
    expect(app.location).toBe("Amsterdam");
    expect(app.mode).toBe("Hybrid");
    expect(app.salary).toBe("€80k–€95k");
    expect(app.postingText).toBe("Senior Engineer at Northwind");
    expect(app.extracted).toEqual(sampleExtracted({ language: "Dutch" }));
    expect(app.extractedWith).toBe("extract-posting@3");
    expect(app.match).toEqual(sampleMatch(true));
    expect(app.matchedWith).toBe("scorer@1");
    expect(app.language).toBe("Dutch");
    expect(app.tone).toBe("DIRECT");

    const updatedLead = await prisma().lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(updatedLead.applicationId).toBe(app.id);
    expect(updatedLead.seenAt).not.toBeNull();

    const second = await convertLeadToApplication(lead.id, prisma());
    expect(second).toEqual({ applicationId: app.id, created: false });
    expect(await prisma().application.count()).toBe(1);

    // Deleting the Lead leaves the Application intact.
    await deleteLead(lead.id, prisma());
    expect(await prisma().application.findUnique({ where: { id: app.id } })).not.toBeNull();
  });

  it("falls back to the first profile when no Public profile is chosen and nulls lead.applicationId if the Application is deleted", async () => {
    await saveSettings({ publicProfileId: null, defaultTone: "WARM" });
    const lead = await recordLead(
      { postingText: "Hello", extracted: sampleExtracted({ company: "FallbackCo" }), extractedWith: "e@1", match: null, matchedWith: null },
      new Date("2026-12-21T12:00:00Z"),
      prisma(),
    );

    const { applicationId, created } = await convertLeadToApplication(lead.id, prisma());
    expect(created).toBe(true);
    const app = await prisma().application.findUniqueOrThrow({ where: { id: applicationId } });
    expect(app.profileId).toBe("first");

    await prisma().application.delete({ where: { id: applicationId } });
    const after = await prisma().lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(after.applicationId).toBeNull();
  });

  it("deletes a Lead and prunes only Leads older than 180 days", async () => {
    const now = new Date("2026-12-21T12:00:00Z");
    const keep = await recordLead(
      { postingText: "179d", extracted: sampleExtracted({ company: "KeepCo" }), extractedWith: "e@1", match: null, matchedWith: null },
      new Date(now.getTime() - 179 * DAY_MS),
      prisma(),
    );
    const expired = await recordLead(
      { postingText: "181d", extracted: sampleExtracted({ company: "OldCo" }), extractedWith: "e@1", match: null, matchedWith: null },
      new Date(now.getTime() - 181 * DAY_MS),
      prisma(),
    );
    const toDelete = await recordLead(
      { postingText: "Delete me", extracted: sampleExtracted({ company: "GoneCo" }), extractedWith: "e@1", match: null, matchedWith: null },
      now,
      prisma(),
    );

    await deleteLead(toDelete.id, prisma());
    expect(await prisma().lead.findUnique({ where: { id: toDelete.id } })).toBeNull();

    const pruned = await pruneExpiredLeads(now, prisma());
    expect(pruned).toBe(1);
    expect(await prisma().lead.findUnique({ where: { id: expired.id } })).toBeNull();
    expect(await prisma().lead.findUnique({ where: { id: keep.id } })).not.toBeNull();
  });
});
