import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { backupPath } from "@/lib/backup-paths";
import { deleteAllBackups, listBackups, readBackup, restoreBackup, writeBackup } from "@/lib/backups";
import { parseExport } from "@/lib/data-import";
import { testBlobStore } from "@/test/blob";
import { createTestClient, resetDatabase } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));

const prisma = () => db.client!;

beforeEach(async () => {
  testBlobStore.clear();
  await resetDatabase(prisma());
  await prisma().application.create({ data: { id: "kept", company: "Ledgerly" } });
});
afterAll(async () => {
  await prisma().$disconnect();
});

describe("backups in private Blob storage (ADR-0008)", () => {
  it("writes a backup as a private Blob, and lists it newest first", async () => {
    const older = await writeBackup("nightly", new Date(2026, 8, 27, 3));
    testBlobStore.setUploadedAt(`backups/${older}`, new Date("2026-09-27T03:00:00Z"));
    const newer = await writeBackup("before-import", new Date(2026, 8, 28, 12));
    testBlobStore.setUploadedAt(`backups/${newer}`, new Date("2026-09-28T12:00:00Z"));
    expect(testBlobStore.pathnames()).toEqual([`backups/${newer}`, `backups/${older}`].sort());
    expect((await listBackups()).map((backup) => backup.name)).toEqual([newer, older]);
  });

  it("reads a backup back by its name, and nothing for a name that isn't one", async () => {
    const name = await writeBackup("nightly", new Date(2026, 8, 28, 3));
    expect(await readBackup(name)).toContain('"schemaVersion"');
    expect(await readBackup("dossier-backup-missing.json")).toBeNull();
    await expect(readBackup("../secrets.json")).rejects.toThrow(/isn't a backup/);
  });

  it("restores a backup, backing up what it replaces first", async () => {
    const name = await writeBackup("nightly", new Date(2026, 8, 28, 3));
    await prisma().application.create({ data: { company: "Added later" } });
    const result = await restoreBackup(name);
    expect(result.backup).toMatch(/^dossier-backup-before-import-/);
    expect(testBlobStore.pathnames("backups/")).toContain(`backups/${result.backup}`);
    const companies = (await prisma().application.findMany({ select: { company: true } })).map((a) => a.company);
    expect(companies).toEqual(["Ledgerly"]);
    expect(parseExport(new TextDecoder().decode((await testBlobStore.get(`backups/${name}`))!)).ok).toBe(true);
  });

  it("names a backup's path in the Blob store, under backups/", () => {
    expect(backupPath("dossier-backup-nightly-2026-09-28-030000.json")).toBe("backups/dossier-backup-nightly-2026-09-28-030000.json");
  });

  it("deletes every backup (Delete everything)", async () => {
    await writeBackup("nightly", new Date(2026, 8, 28, 3));
    await writeBackup("before-import", new Date(2026, 8, 28, 4));
    await testBlobStore.put("imports/keep-me-not.json", "{}", { contentType: "application/json" });
    await deleteAllBackups();
    expect(testBlobStore.pathnames("backups/")).toEqual([]);
    expect(testBlobStore.pathnames("imports/")).toEqual(["imports/keep-me-not.json"]);
  });
});
