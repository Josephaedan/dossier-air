import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cancelJob } from "@/lib/jobs/runner";
import { addPortfolioWebhook, MAX_PORTFOLIO_WEBHOOKS } from "@/lib/public-resume/webhooks";
import { createTestClient, resetDatabase } from "@/test/db";

import { seedBuiltIns } from "../../../../prisma/seed/built-ins";

import { deleteEverything, updateSettings } from "./actions";
import { createPortfolioWebhook } from "./portfolio-webhooks-actions";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => ({ persistent: false, issuedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) }),
}));
vi.mock("@/lib/env", () => ({
  env: { DOSSIER_SECRET: "s".repeat(32) },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), unstable_rethrow: vi.fn() }));
vi.mock("@/lib/google/account", () => ({ disconnectGoogle: vi.fn(async () => {}) }));
vi.mock("@/lib/backups", () => ({ deleteAllBackups: vi.fn(async () => {}) }));
vi.mock("@/lib/jobs/zip-pdfs", () => ({
  countTailoredDocuments: vi.fn(async () => 0),
  deleteAllDownloads: vi.fn(async () => {}),
  zipPdfsJob: { type: "zip-pdfs" },
}));
vi.mock("@/lib/staged-imports", () => ({ deleteAllStagedImports: vi.fn(async () => {}) }));
vi.mock("@/lib/public-resume/latest", () => ({ removeLatestResume: vi.fn(async () => {}) }));
const webhookHook = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/lib/public-resume/webhook-job", () => ({
  onPublicProfileChanged: async () => {
    webhookHook.calls += 1;
  },
}));

const prisma = () => db.client!;

beforeEach(async () => {
  webhookHook.calls = 0;
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
});

afterEach(async () => {
  for (const { id } of await prisma().job.findMany({ select: { id: true } })) {
    await cancelJob(id);
  }
});

afterAll(() => prisma().$disconnect());

describe("Settings → Portfolio webhook actions & wipe (#28)", () => {
  it("rejects invalid URLs, duplicate URLs, and more than MAX_PORTFOLIO_WEBHOOKS", async () => {
    const invalid = await createPortfolioWebhook({ url: "ftp://bad.example/hook" });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error).toMatch(/http:\/\/ or https:\/\//);

    const first = await createPortfolioWebhook({ url: "https://hooks.example/0" });
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.data.secret).toMatch(/^whsec_/);

    const duplicate = await createPortfolioWebhook({ url: "https://hooks.example/0" });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error).toMatch(/already added/i);

    for (let i = 1; i < MAX_PORTFOLIO_WEBHOOKS; i++) {
      await addPortfolioWebhook(`https://hooks.example/${i}`);
    }
    const overCap = await createPortfolioWebhook({ url: "https://hooks.example/overflow" });
    expect(overCap.ok).toBe(false);
    if (!overCap.ok) expect(overCap.error).toMatch(new RegExp(`${MAX_PORTFOLIO_WEBHOOKS} webhooks already`));
  });

  it("triggers onPublicProfileChanged when entrySkills changes while Public resume is on", async () => {
    await prisma().setting.create({ data: { key: "publicResume", value: "true" } });
    await updateSettings({ entrySkills: false });
    expect(webhookHook.calls).toBe(1);

    // Saving the same value does not re-trigger.
    await updateSettings({ entrySkills: false });
    expect(webhookHook.calls).toBe(1);

    // Unrelated setting change does not trigger.
    await updateSettings({ showDiff: false });
    expect(webhookHook.calls).toBe(1);
  });

  it("wipes PortfolioWebhook rows in deleteEverything", async () => {
    await addPortfolioWebhook("https://hooks.example/wipe-me");
    expect(await prisma().portfolioWebhook.count()).toBe(1);

    await deleteEverything({ confirm: "DELETE" });
    expect(await prisma().portfolioWebhook.count()).toBe(0);
  });
});
