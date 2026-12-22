import { beforeEach, describe, expect, it, vi } from "vitest";

// Every schedule endpoint (ADR-0003) refuses a call without the CRON_SECRET,
// and when it's right runs its work. Each work function is mocked here; the
// work itself is tested in its own module.

const state = vi.hoisted(() => ({ secret: "s".repeat(32) }));
vi.mock("@/lib/env", () => ({ env: { get CRON_SECRET() { return state.secret; } } }));
vi.mock("@/lib/log", () => ({ logServerError: vi.fn() }));
vi.mock("@/lib/backup-schedule", () => ({ runDueNightlyBackup: vi.fn(async () => "not-due") }));
vi.mock("@/lib/archive", () => ({ archiveUntouched: vi.fn(async () => 0) }));
vi.mock("@/lib/jobs/retention", () => ({ sweepFinishedJobs: vi.fn(async () => 0) }));
vi.mock("@/lib/agent/schedule", () => ({ runJobAgentCheck: vi.fn(async () => null) }));
vi.mock("@/lib/google/sync", () => ({ runInboxCheckIfDue: vi.fn(async () => "not-due") }));
vi.mock("@/lib/notifications/notify", () => ({ sendDueDeliveries: vi.fn(async () => 0) }));
vi.mock("@/lib/notifications/daily", () => ({ runDailyCheck: vi.fn(async () => "waiting") }));
vi.mock("@/lib/content-source/proposal-schedule", () => ({ sendDueProposals: vi.fn(async () => ({ status: "nothing" })) }));
vi.mock("@/lib/startups/schedule", () => ({ startDueStartupsRefresh: vi.fn(async () => null) }));

import { runDueNightlyBackup } from "@/lib/backup-schedule";
import { archiveUntouched } from "@/lib/archive";
import { sweepFinishedJobs } from "@/lib/jobs/retention";
import { runJobAgentCheck } from "@/lib/agent/schedule";
import { runInboxCheckIfDue } from "@/lib/google/sync";
import { sendDueDeliveries } from "@/lib/notifications/notify";
import { sendDueProposals } from "@/lib/content-source/proposal-schedule";
import { startDueStartupsRefresh } from "@/lib/startups/schedule";

import * as backups from "./backups/route";
import * as archive from "./archive/route";
import * as jobRetention from "./job-retention/route";
import * as jobAgent from "./job-agent/route";
import * as inbox from "./inbox/route";
import * as notifications from "./notifications/route";
import * as contentProposals from "./content-proposals/route";
import * as startups from "./startups/route";

const routes = [
  ["backups", backups, runDueNightlyBackup],
  ["archive", archive, archiveUntouched],
  ["job-retention", jobRetention, sweepFinishedJobs],
  ["job-agent", jobAgent, runJobAgentCheck],
  ["inbox", inbox, runInboxCheckIfDue],
  ["notifications", notifications, sendDueDeliveries],
  ["startups", startups, startDueStartupsRefresh],
  ["content-proposals", contentProposals, sendDueProposals],
] as const;

const request = (method: "GET" | "POST", authorization?: string) =>
  new Request("https://dossier.example.com/api/schedule/x", { method, headers: authorization ? { authorization } : {} });

beforeEach(() => {
  state.secret = "s".repeat(32);
  vi.clearAllMocks();
});

describe.each(routes)("/api/schedule/%s", (kind, route, work) => {
  it.each(["GET", "POST"] as const)("%s refuses a call without the secret, and does no work", async (method) => {
    const response = await route[method](request(method));
    expect(response.status).toBe(401);
    expect(work).not.toHaveBeenCalled();
  });

  it.each(["GET", "POST"] as const)("%s refuses a wrong secret, and does no work", async (method) => {
    const response = await route[method](request(method, `Bearer ${"x".repeat(32)}`));
    expect(response.status).toBe(401);
    expect(work).not.toHaveBeenCalled();
  });

  it("refuses everything while no CRON_SECRET is set", async () => {
    state.secret = undefined as never;
    const response = await route.POST(request("POST", "Bearer undefined"));
    expect(response.status).toBe(401);
    expect(work).not.toHaveBeenCalled();
  });

  it("does its work for Vercel's bearer secret, and says which kind ran", async () => {
    const response = await route.GET(request("GET", `Bearer ${"s".repeat(32)}`));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(expect.objectContaining({ kind }));
    expect(work).toHaveBeenCalledTimes(1);
  });
});
