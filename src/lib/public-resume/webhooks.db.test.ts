import { createHmac } from "node:crypto";

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cancelJob } from "@/lib/jobs/runner";
import { decryptSecret, PORTFOLIO_WEBHOOK_SECRET } from "@/lib/secrets";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { seedBuiltIns } from "../../../prisma/seed/built-ins";

import { changePublicResume } from "./settings";
import { portfolioWebhookTiming, queuePortfolioWebhooks } from "./webhook-job";
import {
  addPortfolioWebhook,
  deliverPortfolioWebhooks,
  listPortfolioWebhooks,
  removePortfolioWebhook,
} from "./webhooks";

const db = vi.hoisted(() => ({
  raw: undefined as ReturnType<typeof createTestClient> | undefined,
  client: undefined as ReturnType<typeof createTestClient> | undefined,
}));
vi.mock("@/lib/content-source/proposal-hook", () => ({ onProposalWrite: vi.fn(async () => {}) }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  const { watchProfileWrites } = await import("./watch-writes");
  db.raw = createTestClient();
  db.client = watchProfileWrites(db.raw);
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({
  env: {
    DOSSIER_SECRET: "s".repeat(32),
    DOSSIER_PUBLIC_URL: "https://dossier.example",
  },
}));
vi.mock("@/lib/pdf/render", () => ({
  renderPdfWithPreview: vi.fn(async () => ({ pdf: new TextEncoder().encode("%PDF mock"), preview: new TextEncoder().encode("PNG mock") })),
}));

type CapturedCall = { url: string; headers: Headers; body: string };
const receiver = vi.hoisted(() => ({
  calls: [] as CapturedCall[],
  failUrls: new Map<string, number>(),
  hold: false,
  release: [] as (() => void)[],
}));

const raw = () => db.raw!;
const prisma = () => db.client!;
const jobs = () =>
  raw().job.findMany({ where: { type: "portfolio-webhooks" }, orderBy: { createdAt: "asc" } });
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 15_000, interval: 25 });
const edit = (name: string, profileId = TEST_PROFILE_ID) =>
  prisma().skill.create({ data: { profileId, name } });
const publicResume = (on = true) =>
  raw().setting.upsert({
    where: { key: "publicResume" },
    create: { key: "publicResume", value: String(on) },
    update: { value: String(on) },
  });

beforeEach(async () => {
  portfolioWebhookTiming.ms = 40;
  receiver.calls = [];
  receiver.failUrls = new Map();
  receiver.hold = false;
  receiver.release = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      receiver.calls.push({
        url,
        headers: new Headers(init?.headers),
        body: String(init?.body ?? ""),
      });
      if (receiver.hold) {
        await new Promise<void>((resolve) => receiver.release.push(resolve));
      }
      const status = receiver.failUrls.get(url);
      if (status) return new Response("private receiver stack trace", { status });
      return new Response(null, { status: 204 });
    }),
  );

  await resetDatabase(raw());
  await seedBuiltIns(raw());
  await publicResume(true);
});

afterEach(async () => {
  for (const { id } of await raw().job.findMany({ select: { id: true } })) {
    await cancelJob(id);
  }
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await raw().$disconnect();
});

describe("Portfolio webhooks CRUD & delivery (#28)", () => {
  it("stores signing secrets encrypted with whsec_ prefix, never lists them, and removes webhooks cleanly", async () => {
    const { webhook, secret } = await addPortfolioWebhook("https://hooks.example/deploy");
    expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(webhook.url).toBe("https://hooks.example/deploy");

    const row = await raw().portfolioWebhook.findUniqueOrThrow({ where: { id: webhook.id } });
    expect(row.secretEnc).not.toBe(secret);
    expect(decryptSecret(PORTFOLIO_WEBHOOK_SECRET, row.secretEnc)).toBe(secret);

    const listed = await listPortfolioWebhooks();
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty("secretEnc");
    expect(listed[0]).not.toHaveProperty("secret");

    await removePortfolioWebhook(webhook.id);
    expect(await listPortfolioWebhooks()).toEqual([]);
  });

  it("folds rapid Public profile edits into one signed POST per webhook URL", async () => {
    const first = await addPortfolioWebhook("https://one.example/hook");
    const second = await addPortfolioWebhook("https://two.example/hook");

    for (const name of ["TypeScript", "Postgres", "Next.js", "Prisma"]) {
      await edit(name);
    }

    await until(() => expect(receiver.calls).toHaveLength(2));
    await until(async () => expect((await jobs()).every((j) => j.status === "DONE")).toBe(true));
    expect(await jobs()).toHaveLength(1);

    const listed = await listPortfolioWebhooks();
    expect(listed.every((w) => w.lastStatus === 204 && w.lastSuccessAt !== null && w.lastError === null)).toBe(true);

    for (const { webhook, secret } of [first, second]) {
      const call = receiver.calls.find((c) => c.url === webhook.url);
      expect(call).toBeDefined();
      expect(call!.headers.get("x-dossier-event")).toBe("profile.changed");
      const payload = JSON.parse(call!.body) as { event: string; at: string; profileUrl: string };
      expect(payload.event).toBe("profile.changed");
      expect(payload.profileUrl).toBe("https://dossier.example/api/public/profile");

      const sig = call!.headers.get("x-dossier-signature")!;
      const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(sig);
      expect(match).not.toBeNull();
      const expected = createHmac("sha256", secret).update(`${match![1]}.${call!.body}`).digest("hex");
      expect(match![2]).toBe(expected);
    }
  });

  it("records failures without blocking other webhooks, hides response bodies, and retries on the next change", async () => {
    const failing = await addPortfolioWebhook("https://fail.example/hook");
    const healthy = await addPortfolioWebhook("https://ok.example/hook");
    receiver.failUrls.set(failing.webhook.url, 502);

    await edit("Rust");
    await until(() => expect(receiver.calls).toHaveLength(2));
    await until(async () => expect((await jobs())[0]?.status).toBe("DONE"));

    const afterFailure = await listPortfolioWebhooks();
    const failedRow = afterFailure.find((w) => w.id === failing.webhook.id)!;
    const healthyRow = afterFailure.find((w) => w.id === healthy.webhook.id)!;

    expect(failedRow.lastAttemptAt).not.toBeNull();
    expect(failedRow.lastSuccessAt).toBeNull();
    expect(failedRow.lastStatus).toBe(502);
    expect(failedRow.lastError).toBe("The webhook answered 502.");
    expect(failedRow.lastError).not.toContain("stack trace");

    expect(healthyRow.lastAttemptAt).not.toBeNull();
    expect(healthyRow.lastSuccessAt).not.toBeNull();
    expect(healthyRow.lastStatus).toBe(204);
    expect(healthyRow.lastError).toBeNull();

    // Receiver recovers; next profile change retries both and clears lastError.
    receiver.failUrls.delete(failing.webhook.url);
    await edit("Go");
    await until(() => expect(receiver.calls).toHaveLength(4));
    await until(async () => expect((await jobs()).every((j) => j.status === "DONE")).toBe(true));

    const retried = (await listPortfolioWebhooks()).find((w) => w.id === failing.webhook.id)!;
    expect(retried.lastStatus).toBe(204);
    expect(retried.lastError).toBeNull();
    expect(retried.lastSuccessAt).not.toBeNull();
  });

  it("records an unreadable secret error without blocking other webhooks", async () => {
    const broken = await raw().portfolioWebhook.create({
      data: { url: "https://broken.example/hook", secretEnc: "v1.bad.data" },
    });
    const healthy = await addPortfolioWebhook("https://ok.example/hook");

    const result = await deliverPortfolioWebhooks({ now: new Date("2026-12-21T15:00:00Z") });
    expect(result).toEqual({ attempted: 2, succeeded: 1, failed: 1 });

    const listed = await listPortfolioWebhooks();
    expect(listed.find((w) => w.id === broken.id)?.lastError).toMatch(/can't be read/i);
    expect(listed.find((w) => w.id === broken.id)?.lastStatus).toBeNull();
    expect(listed.find((w) => w.id === healthy.webhook.id)?.lastStatus).toBe(204);
  });

  it("queues a follow-up job when an edit happens while a delivery is already sending", async () => {
    await addPortfolioWebhook("https://slow.example/hook");
    receiver.hold = true;

    await edit("First");
    await until(() => expect(receiver.calls).toHaveLength(1));

    await edit("Second");
    receiver.release.shift()?.();
    await until(() => expect(receiver.calls).toHaveLength(2));
    receiver.release.shift()?.();

    await until(async () => expect((await jobs()).filter((j) => j.status === "DONE")).toHaveLength(2));
  });

  it("does not trigger webhooks for Theme writes or when no webhooks exist", async () => {
    await edit("NoHook");
    expect(await jobs()).toHaveLength(0);

    await addPortfolioWebhook("https://hooks.example/deploy");
    await prisma().theme.create({
      data: {
        name: "Custom Theme",
        headFont: "NEWSREADER",
        bodyFont: "INTER",
        accent: "#112233",
      },
    });
    expect(await jobs()).toHaveLength(0);
  });

  it("does not trigger webhooks when publicResume is off or when editing a non-Public profile", async () => {
    await raw().profile.create({ data: { id: "private-profile", name: "Private", sort: 1 } });
    await addPortfolioWebhook("https://hooks.example/deploy");

    await edit("PrivateSkill", "private-profile");
    expect(await jobs()).toHaveLength(0);

    await publicResume(false);
    await edit("HiddenSkill", TEST_PROFILE_ID);
    expect(await jobs()).toHaveLength(0);
  });

  it("triggers webhooks when publicResume turns on, or when publicProfileId or publicFields change, not for theme or budget", async () => {
    await publicResume(false);
    await raw().profile.create({ data: { id: "second", name: "Design", sort: 1 } });
    await addPortfolioWebhook("https://hooks.example/deploy");

    await changePublicResume({ themeId: "classic", budgetUsd: 25 });
    expect(await jobs()).toHaveLength(0);

    // Turning Public resume on notifies Portfolios that the Content API is now live.
    await changePublicResume({ on: true });
    await until(() => expect(receiver.calls).toHaveLength(1));
    await until(async () => expect((await jobs()).every((j) => j.status === "DONE")).toBe(true));

    await changePublicResume({ themeId: "editorial", budgetUsd: 10 });
    expect(await jobs()).toHaveLength(1);

    await changePublicResume({ profileId: "second" });
    await until(() => expect(receiver.calls).toHaveLength(2));
    await until(async () => expect((await jobs()).every((j) => j.status === "DONE")).toBe(true));

    await changePublicResume({
      fields: { email: true, phone: true, address: false, location: true, links: true },
    });
    await until(() => expect(receiver.calls).toHaveLength(3));
    await until(async () => expect((await jobs()).every((j) => j.status === "DONE")).toBe(true));
  });

  it("handles a webhook deleted while its POST is in flight without breaking other webhooks", async () => {
    const doomed = await addPortfolioWebhook("https://doomed.example/hook");
    const healthy = await addPortfolioWebhook("https://healthy.example/hook");
    receiver.hold = true;

    const delivery = deliverPortfolioWebhooks({ now: new Date("2026-12-21T15:00:00Z") });
    await until(() => expect(receiver.calls).toHaveLength(2));

    await removePortfolioWebhook(doomed.webhook.id);
    for (const release of receiver.release) release();

    const result = await delivery;
    expect(result).toEqual({ attempted: 2, succeeded: 2, failed: 0 });
    const listed = await listPortfolioWebhooks();
    expect(listed.map((w) => w.id)).toEqual([healthy.webhook.id]);
    expect(listed[0].lastStatus).toBe(204);
  });

  it("copes with concurrent queueing calls and folds them into one job", async () => {
    await addPortfolioWebhook("https://hooks.example/deploy");
    portfolioWebhookTiming.ms = 500;
    await Promise.all(Array.from({ length: 20 }, () => queuePortfolioWebhooks()));
    expect(await jobs()).toHaveLength(1);
  });
});
