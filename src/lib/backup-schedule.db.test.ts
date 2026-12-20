import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { loadSettings, saveSettings } from "@/lib/settings-data";
import { importExport, parseExport } from "@/lib/data-import";
import { EMPTY_QUERY } from "@/lib/job-search/search";
import { createTestClient, resetDatabase } from "@/test/db";

import { backupDue, lastNightlyBackup, pruneBackups, runDueNightlyBackup, runNightlyBackup } from "./backup-schedule";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
const dataDir = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/env", () => ({
  env: { get DOSSIER_DATA_DIR() { return dataDir.path; }, DOSSIER_BACKUP_RETENTION_DAYS: 14, DOSSIER_SECRET: "s".repeat(32) },
}));
vi.mock("@/lib/log", () => ({ logServerError: vi.fn() }));

const prisma = () => db.client!;
const backups = () => readdir(path.join(dataDir.path, "backups")).catch(() => [] as string[]);

beforeEach(async () => {
  dataDir.path = await mkdtemp(path.join(tmpdir(), "dossier-backups-"));
  await resetDatabase(prisma());
  await prisma().application.create({ data: { company: "Ledgerly" } });
});
afterAll(async () => {
  await rm(dataDir.path, { recursive: true, force: true });
  await prisma().$disconnect();
});

describe("nightly backups (E10-7)", () => {
  it("is due once a night, in the Owner's time zone, when the last one is from an earlier day there", () => {
    const amsterdam = "Europe/Amsterdam";
    const at = (iso: string) => new Date(iso);
    // 03:30 in Amsterdam (CEST, UTC+2) on 28 September 2026.
    expect(backupDue(at("2026-09-28T01:30:00Z"), amsterdam, null)).toBe(true);
    // Mid-afternoon, two hours after the last: not night, and not a day yet.
    expect(backupDue(at("2026-09-28T12:00:00Z"), amsterdam, at("2026-09-28T10:00:00Z"))).toBe(false);
    // Already written on this Amsterdam day: not again tonight.
    expect(backupDue(at("2026-09-28T01:45:00Z"), amsterdam, at("2026-09-28T01:30:00Z"))).toBe(false);
    // Yesterday's, written at 22:30 there: due again.
    expect(backupDue(at("2026-09-28T01:30:00Z"), amsterdam, at("2026-09-27T20:30:00Z"))).toBe(true);
    // A day after the last, even in the afternoon, when the calls never come at night.
    expect(backupDue(at("2026-09-28T12:00:00Z"), amsterdam, at("2026-09-27T11:00:00Z"))).toBe(true);
  });

  it("writes one a day from a once-a-day call at 02:00 UTC, which is the evening before in Los Angeles", async () => {
    await saveSettings({ nightlyBackup: true, timeZone: "America/Los_Angeles" });
    expect(await runDueNightlyBackup(new Date("2026-09-28T02:00:00Z"))).toBe("written");
    expect(await runDueNightlyBackup(new Date("2026-09-29T02:00:00Z"))).toBe("written");
    expect(await runDueNightlyBackup(new Date("2026-09-29T02:00:05Z"))).toBe("not-due");
    expect(await backups()).toHaveLength(2);
  });

  it("writes one backup however often it's called, even when the backups folder is emptied between calls", async () => {
    await saveSettings({ nightlyBackup: true, timeZone: "Europe/Amsterdam" });
    expect(await runDueNightlyBackup(new Date("2026-09-28T01:30:00Z"))).toBe("written");
    await rm(path.join(dataDir.path, "backups"), { recursive: true, force: true });
    expect(await runDueNightlyBackup(new Date("2026-09-28T01:50:00Z"))).toBe("not-due");
    expect(await backups()).toEqual([]);
  });

  it("write an export while they're on", async () => {
    const search = await prisma().agentSearch.create({ data: { name: "Design", query: { ...EMPTY_QUERY, keywords: "Designer", country: "nl" }, enabled: false } });
    const candidate = await prisma().agentCandidate.create({ data: { source: "JSEARCH", externalId: "backup", dedupeKey: "backup", title: "Designer" } });
    await prisma().agentCandidateSearch.createMany({ data: [
      { candidateId: candidate.id, searchId: search.id, searchName: "Original name" },
      { candidateId: candidate.id, searchId: null, searchName: "Deleted search" },
    ] });
    const now = new Date(2026, 8, 28, 3, 0);
    expect(await runNightlyBackup(now)).toBe("written");
    expect(await backups()).toEqual(["dossier-backup-nightly-2026-09-28-030000.json"]);
    expect(await lastNightlyBackup()).toBeInstanceOf(Date);
    const parsed = parseExport(await readFile(path.join(dataDir.path, "backups", (await backups())[0]), "utf8"));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.data.schemaVersion).toBe(17);
    expect(parsed.data.agentSearches).toEqual([expect.objectContaining({ id: search.id, name: "Design", enabled: false })]);
    expect(parsed.data.agentCandidateSearches).toHaveLength(2);
    await prisma().agentCandidate.deleteMany();
    await prisma().agentSearch.deleteMany();
    await importExport(prisma(), parsed.data);
    expect(await prisma().agentSearch.findUnique({ where: { id: search.id } })).toMatchObject({ name: "Design", enabled: false });
    expect(await prisma().agentCandidateSearch.findMany({ orderBy: { searchName: "asc" } })).toEqual([
      expect.objectContaining({ candidateId: candidate.id, searchId: null, searchName: "Deleted search" }),
      expect.objectContaining({ candidateId: candidate.id, searchId: search.id, searchName: "Original name" }),
    ]);
  });

  it("does the night's backup once, however often the endpoint is called", async () => {
    await saveSettings({ nightlyBackup: true, timeZone: "Europe/Amsterdam" });
    const dir = path.join(dataDir.path, "backups");
    const called = async (iso: string) => {
      const result = await runDueNightlyBackup(new Date(iso));
      // The file's modified time is when it was written: set it to that moment, as a real run would.
      for (const name of await backups()) await utimes(path.join(dir, name), new Date(iso), new Date(iso));
      return result;
    };
    expect(await called("2026-09-28T01:30:00Z")).toBe("written");
    expect(await called("2026-09-28T01:50:00Z")).toBe("not-due");
    expect(await called("2026-09-28T02:20:00Z")).toBe("not-due");
    expect(await backups()).toEqual(["dossier-backup-nightly-2026-09-28-013000.json"]);
    // In the afternoon, a day that's not night here: nothing.
    expect(await called("2026-09-28T12:00:00Z")).toBe("not-due");
    expect(await backups()).toHaveLength(1);
    // The next night.
    expect(await called("2026-09-29T01:10:00Z")).toBe("written");
    expect(await backups()).toHaveLength(2);
  });

  it("don't back up while they're off", async () => {
    await saveSettings({ nightlyBackup: false });
    expect(await runDueNightlyBackup(new Date("2026-09-28T01:30:00Z"))).toBe("off");
    expect(await backups()).toEqual([]);
  });

  it("write nothing while they're off", async () => {
    await saveSettings({ nightlyBackup: false });
    expect(await runNightlyBackup()).toBe("off");
    expect(await backups()).toEqual([]);
  });

  it("remove backups past the retention", async () => {
    const dir = path.join(dataDir.path, "backups");
    await runNightlyBackup(new Date(2026, 8, 28, 3));
    const old = path.join(dir, "dossier-backup-nightly-2026-09-01-030000.json");
    await writeFile(old, "{}");
    const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    await utimes(old, monthAgo, monthAgo);
    expect(await pruneBackups(new Date())).toBe(1);
    expect(await backups()).toEqual(["dossier-backup-nightly-2026-09-28-030000.json"]);
  });

  it("keep a failure for the settings row, and clear it after a success", async () => {
    // A file where the folder should be: the backup can't be written.
    await writeFile(path.join(dataDir.path, "backups"), "not a folder");
    await expect(runNightlyBackup()).rejects.toThrow();
    expect((await loadSettings()).backupProblem).toMatch(/EEXIST|ENOTDIR/);

    await rm(path.join(dataDir.path, "backups"));
    await runNightlyBackup();
    expect((await loadSettings()).backupProblem).toBeNull();
  });
});
