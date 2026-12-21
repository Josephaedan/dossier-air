import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { saveSettings } from "@/lib/settings-data";
import type { FoundPosting } from "@/lib/job-search/search";
import { keepFound } from "@/lib/library";
import { emit, sendDueDeliveries } from "@/lib/notifications/notify";
import { startStartupsRefresh } from "@/lib/startups/refresh";
import { testBlobStore } from "@/test/blob";
import { createTestClient, resetDatabase } from "@/test/db";

import { POST as archivePost } from "./archive/route";
import { POST as backupsPost } from "./backups/route";
import { POST as inboxPost } from "./inbox/route";
import { POST as jobRetentionPost } from "./job-retention/route";
import { POST as notificationsPost } from "./notifications/route";
import { POST as startupsPost } from "./startups/route";

// The schedule endpoints (ADR-0003) with the real database: called twice, the
// work is done once. Called late or not at all, nothing else changes. Only
// the outside world is mocked: the mail and calendar, the sending of
// notifications and the startups' sites.

const state = vi.hoisted(() => ({ secret: "c".repeat(32) }));
vi.mock("@/lib/env", () => ({
  env: {
    get CRON_SECRET() { return state.secret; },
    DOSSIER_BACKUP_RETENTION_DAYS: 14,
    DOSSIER_SECRET: "a".repeat(32),
  },
}));
vi.mock("@/lib/log", () => ({ logServerError: vi.fn() }));

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
const prisma = () => db.client!;

// Startups' refresh is the outside world's work (the two sources, the sites):
// it records itself in Settings, as the real one does at its end.
vi.mock("@/lib/startups/refresh", async () => {
  const { saveSettings } = await import("@/lib/settings-data");
  return {
    STARTUPS_JOB_KEY: "startups-refresh",
    startStartupsRefresh: vi.fn(async () => {
      await saveSettings({ startupsLastRefresh: { at: new Date().toISOString(), added: 0, sources: [], emailsFound: 0 } });
      return "job-1";
    }),
  };
});

vi.mock("@/lib/notifications/notify", () => ({
  emit: vi.fn(async () => 1),
  sendDueDeliveries: vi.fn(async () => 0),
}));

// The inbox check's Google calls: the account is in the database, the mail and calendar are not.
vi.mock("@/lib/google/account", () => ({
  googleConnection: vi.fn(async () => {
    const account = await prisma().googleAccount.findFirst();
    if (!account) return { status: "disconnected" };
    return { status: "connected", email: account.email, canSend: false, canRead: true, canUseCalendar: false, lastSyncAt: account.lastSyncAt, syncProblem: null, signInProblem: false };
  }),
  loadGoogleAccount: vi.fn(async () => prisma().googleAccount.findFirst()),
}));
vi.mock("@/lib/google/availability", () => ({ pullInterviewEvents: vi.fn(async () => 0) }));
vi.mock("@/lib/google/gmail", () => ({
  currentHistoryId: vi.fn(async () => "history-1"),
  messagesSince: vi.fn(async () => null),
  searchMessages: vi.fn(async () => []),
  getMessage: vi.fn(async () => null),
}));

const DAY_MS = 86_400_000;
const posting = (id: string): FoundPosting => ({
  source: "JSEARCH",
  externalId: id,
  title: `Designer ${id}`,
  company: `Company ${id}`,
  place: "Berlin",
  remote: null,
  salary: "",
  postedAt: null,
  url: `https://jobs.example/${id}`,
  via: "",
  description: `All of ${id}.`,
  complete: true,
});

beforeEach(async () => {
  testBlobStore.clear();
  await resetDatabase(prisma());
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});
afterAll(async () => {
  await prisma().$disconnect();
});

const call = (kind: string, authorization = `Bearer ${state.secret}`) =>
  new Request(`https://dossier.example.com/api/schedule/${kind}`, { method: "POST", headers: { authorization } });
const json = async (response: Response) => (await response.json()) as { ok: boolean; kind: string; result: unknown };

/** Sets the clock, but not timers, so the database keeps working. */
const clockAt = (iso: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
};

describe("POST /api/schedule/archive (ADR-0003)", () => {
  it("moves each untouched posting once, however often it's called", async () => {
    const search = await prisma().postingSearch.create({ data: { query: { keywords: "designer" } }, select: { id: true } });
    await keepFound(search.id, "JSEARCH", [posting("old")], { now: new Date(Date.now() - 400 * DAY_MS) });
    const bearer = `Bearer ${state.secret}`;

    const first = await archivePost(call("archive", bearer));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual(expect.objectContaining({ result: { moved: 1 } }));

    const second = await archivePost(call("archive", bearer));
    expect(await second.json()).toEqual(expect.objectContaining({ result: { moved: 0 } }));
    const row = await prisma().posting.findFirstOrThrow({ where: { externalId: "old" } });
    expect(row.archivedAt).not.toBeNull();
  });

  it("does nothing for a caller without the secret", async () => {
    const search = await prisma().postingSearch.create({ data: { query: { keywords: "designer" } }, select: { id: true } });
    await keepFound(search.id, "JSEARCH", [posting("kept")], { now: new Date(Date.now() - 400 * DAY_MS) });
    expect((await archivePost(call("archive", ""))).status).toBe(401);
    expect((await archivePost(call("archive", "Bearer wrong"))).status).toBe(401);
    const row = await prisma().posting.findFirstOrThrow({ where: { externalId: "kept" } });
    expect(row.archivedAt).toBeNull();
  });
});

describe("the other schedule endpoints do their work once when called twice (ADR-0003)", () => {
  it("backups: one night's backup, and no second one in the same night", async () => {
    await saveSettings({ nightlyBackup: true, timeZone: "Europe/Amsterdam" });
    clockAt("2026-09-28T01:30:00Z");
    expect(await json(await backupsPost(call("backups")))).toEqual(expect.objectContaining({ ok: true, result: "written" }));
    clockAt("2026-09-28T01:50:00Z");
    expect(await json(await backupsPost(call("backups")))).toEqual(expect.objectContaining({ result: "not-due" }));
    expect(testBlobStore.pathnames("backups/")).toHaveLength(1);
  });

  it("startups: the day's refresh starts once, and not again while it's fresh", async () => {
    await saveSettings({
      timeZone: "Europe/Amsterdam",
      startupsViewedAt: "2026-10-22T20:00:00Z",
      startupsLastRefresh: { at: "2026-10-21T12:00:00.000Z", added: 0, sources: [], emailsFound: 0 },
    });
    // 02:30 in Amsterdam, more than a day after the last refresh.
    clockAt("2026-10-23T00:30:00Z");
    expect(await json(await startupsPost(call("startups")))).toEqual(expect.objectContaining({ result: { started: "job-1" } }));
    expect(await json(await startupsPost(call("startups")))).toEqual(expect.objectContaining({ result: { started: null } }));
    expect(vi.mocked(startStartupsRefresh)).toHaveBeenCalledTimes(1);
  });

  it("notifications: the day's interview reminder is sent once", async () => {
    await saveSettings({ timeZone: "Europe/Berlin" });
    await prisma().application.create({
      data: { title: "Designer · Ledgerly", role: "Designer", company: "Ledgerly", status: "INTERVIEW", nextInterviewAt: new Date("2026-11-17T09:00:00Z") },
    });
    // 18:30 on 16 November in Berlin.
    clockAt("2026-11-16T17:30:00Z");
    expect(await json(await notificationsPost(call("notifications")))).toEqual(expect.objectContaining({ result: { delivered: 0, daily: "ran" } }));
    expect(await json(await notificationsPost(call("notifications")))).toEqual(expect.objectContaining({ result: { delivered: 0, daily: "done" } }));
    expect(vi.mocked(sendDueDeliveries)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(emit).mock.calls.map(([name]) => name)).toEqual(["interview.tomorrow"]);
  });

  it("inbox: the check runs once within the Gmail interval, and not again", async () => {
    await prisma().googleAccount.create({ data: { email: "owner@example.com", refreshTokenEnc: "not-a-real-token" } });
    expect(await json(await inboxPost(call("inbox")))).toEqual(expect.objectContaining({ result: "checked" }));
    expect(await json(await inboxPost(call("inbox")))).toEqual(expect.objectContaining({ result: "not-due" }));
    const account = await prisma().googleAccount.findFirstOrThrow();
    expect(account.lastSyncAt).not.toBeNull();
  });

  it("job-retention: deletes Leads older than 180 days and keeps newer ones (#20)", async () => {
    const now = new Date("2026-12-21T12:00:00Z");
    clockAt(now.toISOString());
    const keep = await prisma().lead.create({
      data: {
        company: "KeepCo",
        companyKey: "keepco",
        day: "2026-06-25",
        postingText: "179d old",
        createdAt: new Date(now.getTime() - 179 * DAY_MS),
      },
    });
    const expired = await prisma().lead.create({
      data: {
        company: "OldCo",
        companyKey: "oldco",
        day: "2026-06-23",
        postingText: "181d old",
        createdAt: new Date(now.getTime() - 181 * DAY_MS),
      },
    });

    const response = await jobRetentionPost(call("job-retention"));
    expect(response.status).toBe(200);
    expect(await prisma().lead.findUnique({ where: { id: expired.id } })).toBeNull();
    expect(await prisma().lead.findUnique({ where: { id: keep.id } })).not.toBeNull();
  });
});
