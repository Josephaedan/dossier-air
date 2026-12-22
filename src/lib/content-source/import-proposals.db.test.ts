import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { buildExport } from "@/lib/data-export";
import { importExport, parseExport } from "@/lib/data-import";
import { CONTENT_SOURCE_TOKEN, encryptSecret } from "@/lib/secrets";
import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase } from "@/test/db";

import { seedBuiltIns } from "../../../prisma/seed/built-ins";
import { seedDemo } from "../../../prisma/seed/demo";

import { queueProposalPush } from "./proposal-job";

// An import of the whole account (and so a restore of a backup) replaces the Public profile; it isn't the Owner
// editing it, so it must not become a pull request (#24).
const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  const { watchProfileWrites } = await import("@/lib/public-resume/watch-writes");
  db.client = watchProfileWrites(createTestClient());
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));
vi.mock("@/lib/public-resume/queue", () => ({ onProfileWrite: vi.fn(async () => {}) }));
vi.mock("@/lib/public-resume/webhook-job", () => ({ onPublicProfileChanged: vi.fn(async () => {}) }));
vi.mock("./proposal-job", () => ({ queueProposalPush: vi.fn(async () => {}) }));
vi.mock("@/lib/log", () => ({ logServerError: vi.fn(), logServerWarning: vi.fn() }));

const prisma = () => db.client!;

beforeEach(async () => {
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  await seedDemo(prisma(), { now: new Date(2026, 8, 28, 12) });
  await saveSettings({
    contentSource: "git",
    contentSourceRepo: "octocat/portfolio",
    contentSourceTokenEnc: encryptSecret(CONTENT_SOURCE_TOKEN, "ghp_secret_test_token"),
  });
  vi.mocked(queueProposalPush).mockClear();
});
afterAll(() => prisma().$disconnect());

describe("importing the whole account in Git mode (#24)", () => {
  it("doesn't turn what it writes into Proposed changes", async () => {
    const parsed = parseExport(JSON.stringify(await buildExport(prisma(), { now: new Date(2026, 8, 28, 12) })));
    if (!parsed.ok) throw new Error(parsed.error);
    vi.mocked(queueProposalPush).mockClear();

    await importExport(prisma(), parsed.data);

    expect(await prisma().experience.count()).toBeGreaterThan(0);
    expect(await prisma().portfolioEntry.count()).toBe(0);
    expect(queueProposalPush).not.toHaveBeenCalled();
  });
});
