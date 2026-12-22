import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { backupPath } from "@/lib/backup-paths";
import { buildExport } from "@/lib/data-export";
import { importExport, parseExport } from "@/lib/data-import";
import { testBlobStore } from "@/test/blob";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { seedBuiltIns } from "../../../../prisma/seed/built-ins";
import { seedDemo } from "../../../../prisma/seed/demo";

import { deleteEverything } from "./actions";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => ({ persistent: false, issuedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// Runs between the first pass over the files and the database wipe, so a test can put a file in the store mid-wipe.
const wipe = vi.hoisted(() => ({ duringWipe: undefined as undefined | (() => Promise<void>) }));
vi.mock("@/lib/google/account", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/google/account")>();
  return {
    ...actual,
    disconnectGoogle: async () => {
      await wipe.duringWipe?.();
      return actual.disconnectGoogle();
    },
  };
});
const redirected = vi.hoisted(() => ({ to: "" }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    redirected.to = to;
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  },
  unstable_rethrow: (error: unknown) => {
    if ((error as { digest?: string }).digest?.startsWith("NEXT_REDIRECT")) throw error;
  },
}));

const prisma = () => db.client!;
const now = new Date(2026, 8, 28, 12);
const snapshot = async () => JSON.stringify({ ...(await buildExport(prisma(), { now })), exportedAt: null });

beforeEach(async () => {
  testBlobStore.clear();
  await testBlobStore.put(backupPath("dossier-backup-nightly-2026-09-27-030000.json"), "{}", { contentType: "application/json" });
  await testBlobStore.put("downloads/finished.zip", "zip", { contentType: "application/zip" });
  await testBlobStore.put("public/latest-resume.pdf", "%PDF", { contentType: "application/pdf" });
  await testBlobStore.put("public/latest-resume.png", "PNG", { contentType: "image/png" });
  await testBlobStore.put("imports/0b6f1d2e.json", "{}", { contentType: "application/json" });
  redirected.to = "";
  wipe.duringWipe = undefined;
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  await seedDemo(prisma(), { now });
  await prisma().theme.create({ data: { id: "mine", name: "Mine", headFont: "GEIST", bodyFont: "GEIST", accent: "#224466" } });
  await prisma().setting.create({ data: { key: "paper", value: "LETTER" } });
  await prisma().job.create({ data: { type: "refine", key: "refine:x", status: "DONE", input: {} } });
});
afterAll(async () => {
  await prisma().$disconnect();
});

describe("deleteEverything (E10-8)", () => {
  it("wipes all user data and the backups, keeps the built-in themes, and lands on the dashboard", async () => {
    // A saved posting from Find jobs goes too (E14-9).
    await prisma().posting.create({ data: { source: "JSEARCH", externalId: "job-1", savedAt: new Date() } });
    await prisma().postingSearch.create({ data: { source: "JSEARCH", query: {}, postings: [] } });
    // And what the job agent found (E16).
    const candidate = await prisma().agentCandidate.create({ data: { source: "JSEARCH", externalId: "job-1", dedupeKey: "key-1" } });
    const search = await prisma().agentSearch.create({ data: { name: "Design", query: {} } });
    await prisma().agentCandidateSearch.create({ data: { candidateId: candidate.id, searchId: search.id, searchName: "Design" } });
    await prisma().postingScore.create({ data: { source: "JSEARCH", externalId: "job-1", profileId: TEST_PROFILE_ID, score: 80, reasons: [], redFlags: [], scoredWith: "score-posting@1" } });
    // And Startups, with the fingerprints of ones removed for good (#222).
    await prisma().startup.create({ data: { source: "HN", externalId: "1", company: "Acme", roles: [], emails: [], links: [], reasons: [] } });
    await prisma().startupBlock.create({ data: { hash: "a".repeat(64) } });
    // A posting pasted for Claude chat, and the connector, which goes off (#221).
    await prisma().claudePaste.create({ data: { text: "A posting", expiresAt: new Date(Date.now() + 60_000) } });
    await prisma().setting.create({ data: { key: "connectorEnabledAt", value: "2026-10-23T09:00:00.000Z" } });
    // And its personal tokens (E38-5).
    await prisma().personalToken.create({ data: { name: "Script", hash: "a".repeat(64), passwordFingerprint: "fingerprint" } });
    // And the tokens AI requests used (#290).
    await prisma().aiUsage.create({ data: { task: "extract-posting", provider: "ANTHROPIC", model: "claude-sonnet-5", inputTokens: 900, outputTokens: 300 } });
    // And the sections the user made (#298).
    await prisma().customSection.create({ data: { profileId: TEST_PROFILE_ID, title: "Awards", items: { create: { title: "Best Paper" } } } });
    await expect(deleteEverything({ confirm: "DELETE" })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirected.to).toBe("/");
    const counts = await Promise.all([
      prisma().posting.count(),
      prisma().postingSearch.count(),
      prisma().agentCandidate.count(),
      prisma().postingScore.count(),
      prisma().startup.count(),
      prisma().startupBlock.count(),
      prisma().claudePaste.count(),
      prisma().personalToken.count(),
      prisma().application.count(),
      prisma().document.count(),
      prisma().skill.count(),
      prisma().experience.count(),
      prisma().project.count(),
      prisma().certification.count(),
      prisma().publication.count(),
      prisma().customSection.count(),
      prisma().customItem.count(),
      prisma().profileField.count(),
      prisma().setting.count(),
      prisma().job.count(),
      prisma().aiUsage.count(),
      prisma().theme.count({ where: { builtIn: false } }),
    ]);
    expect(counts).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(await prisma().agentSearch.count()).toBe(0);
    expect(await prisma().agentCandidateSearch.count()).toBe(0);
    expect(await prisma().theme.count({ where: { builtIn: true } })).toBe(16);
    expect(testBlobStore.pathnames()).toEqual([]);
  });

  it("does nothing without DELETE typed exactly", async () => {
    expect(await deleteEverything({ confirm: "delete" as "DELETE" })).toMatchObject({ ok: false });
    expect(await prisma().application.count()).toBeGreaterThan(0);
  });

  it("comes back whole from an export (the epic's round trip)", async () => {
    const before = await snapshot();
    const file = parseExport(JSON.stringify(await buildExport(prisma(), { now })));
    await deleteEverything({ confirm: "DELETE" }).catch(() => {});
    expect(await prisma().application.count()).toBe(0);

    if (!file.ok) throw new Error(file.error);
    await importExport(prisma(), file.data);
    expect(await snapshot()).toBe(before);
  });

  it("removes Leads, Visitor rate limits and Visitor usage", async () => {
    // A posting a Visitor gave for a tailored resume (#20), and the counters that came with it.
    await prisma().lead.create({ data: { company: "Acme", companyKey: "acme", day: "2026-09-28", postingText: "The full posting" } });
    await prisma().visitorRateLimit.create({ data: { ipHash: "a".repeat(64), hits: [Date.now()] } });
    await prisma().visitorUsage.create({ data: { month: "2026-09", task: "extract-posting", provider: "ANTHROPIC", model: "claude-sonnet-5", costMicroUsd: 1200 } });
    await expect(deleteEverything({ confirm: "DELETE" })).rejects.toThrow("NEXT_REDIRECT");
    expect(await Promise.all([prisma().lead.count(), prisma().visitorRateLimit.count(), prisma().visitorUsage.count()])).toEqual([0, 0, 0]);
  });

  it("keeps everything and says so when the Blob store fails", async () => {
    await prisma().googleAccount.create({ data: { email: "owner@example.com", refreshTokenEnc: "x" } });
    await prisma().lead.create({ data: { company: "Acme", companyKey: "acme", day: "2026-09-28" } });
    const before = await Promise.all([prisma().profile.count(), prisma().application.count()]);
    testBlobStore.failDeletes(new Error("Blob store is down"));
    const result = await deleteEverything({ confirm: "DELETE" });
    expect(result).toEqual({
      ok: false,
      error: "Couldn't delete your files from the Blob store, so your profile and applications were left as they were. Some files may be gone already. Try again.",
    });
    expect(redirected.to).toBe("");
    expect(await Promise.all([prisma().profile.count(), prisma().application.count()])).toEqual(before);
    expect(await prisma().lead.count()).toBe(1);
    expect(await prisma().googleAccount.count()).toBe(1);
  });

  it("finishes when no Blob store is connected, since there are no files to delete", async () => {
    testBlobStore.setConfigured(false);
    await expect(deleteEverything({ confirm: "DELETE" })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirected.to).toBe("/");
    expect(await prisma().application.count()).toBe(0);
  });

  it("deletes files that appear while the wipe runs", async () => {
    // A render the wipe's own writes queued, and a backup a job was still writing.
    wipe.duringWipe = async () => {
      await testBlobStore.put("public/latest-resume.pdf", "%PDF", { contentType: "application/pdf" });
      await testBlobStore.put(backupPath("dossier-backup-late.json"), "{}", { contentType: "application/json" });
    };
    await expect(deleteEverything({ confirm: "DELETE" })).rejects.toThrow("NEXT_REDIRECT");
    expect(testBlobStore.pathnames()).toEqual([]);
  });

  it("still finishes when only the second pass over the files fails", async () => {
    wipe.duringWipe = async () => {
      await testBlobStore.put("downloads/late.zip", "zip", { contentType: "application/zip" });
      testBlobStore.failDeletes(new Error("Blob store is down"));
    };
    await expect(deleteEverything({ confirm: "DELETE" })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirected.to).toBe("/");
    expect(await prisma().application.count()).toBe(0);
  });
});
