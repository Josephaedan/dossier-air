import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { backupPath } from "@/lib/backup-paths";
import { writeBackup } from "@/lib/backups";
import { testBlobStore } from "@/test/blob";
import { createTestClient, resetDatabase } from "@/test/db";

import { restoreFromBackup } from "./actions";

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
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32), DOSSIER_BACKUP_RETENTION_DAYS: 14 } }));

const prisma = () => db.client!;

beforeEach(async () => {
  testBlobStore.clear();
  await resetDatabase(prisma());
  await prisma().application.create({ data: { id: "kept", company: "Ledgerly" } });
});
afterAll(async () => {
  await prisma().$disconnect();
});

describe("restoreFromBackup (issue #12)", () => {
  it("restores a backup from Blob storage in place of the current data, backing that up first", async () => {
    const name = await writeBackup("nightly", new Date(2026, 8, 28, 3));
    await prisma().application.create({ data: { company: "Added later" } });

    const result = await restoreFromBackup({ name });
    expect(result).toMatchObject({ ok: true, data: { backup: expect.stringMatching(/^dossier-backup-before-import-/) } });
    if (!result.ok) throw new Error(result.error);
    expect(testBlobStore.pathnames("backups/")).toContain(backupPath(result.data.backup));
    const companies = (await prisma().application.findMany({ select: { company: true } })).map((application) => application.company);
    expect(companies).toEqual(["Ledgerly"]);
  });

  it("refuses a name that isn't a backup, and changes nothing", async () => {
    await prisma().application.create({ data: { company: "Added later" } });
    expect(await restoreFromBackup({ name: "../imports/0b6f.json" })).toMatchObject({ ok: false });
    expect(await prisma().application.count()).toBe(2);
  });
});
