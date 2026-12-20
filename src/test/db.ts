import type { PrismaClient } from "@/generated/prisma/client";
import { createPrismaClient } from "@/lib/database";

/**
 * The database for `*.db.test.ts` files: TEST_DATABASE_URL, or DATABASE_URL
 * with "_test" added to the database name. Refuses any database whose name
 * doesn't end in "_test", so tests can never wipe development data.
 */
export function testDatabaseUrl(): string {
  const explicit = process.env.TEST_DATABASE_URL;
  const base = process.env.DATABASE_URL;
  if (!explicit && !base) {
    throw new Error("Database tests need DATABASE_URL or TEST_DATABASE_URL.");
  }
  const url = new URL(explicit ?? base!);
  if (!explicit) url.pathname = `${url.pathname}_test`;
  if (!url.pathname.endsWith("_test")) {
    throw new Error(`Refusing to run database tests against "${url.pathname.slice(1)}": its name must end in "_test".`);
  }
  return url.toString();
}

export function createTestClient(): PrismaClient {
  return createPrismaClient(testDatabaseUrl());
}

/** The profile a migrated database starts with (the profiles migration's id, E24-1). */
export const TEST_PROFILE_ID = "first";

/**
 * Empties every table, so each test starts from a blank database: one empty
 * profile, as after the migrations, with its levels chosen (E24-3), so
 * scoring can go ahead; a test of the wait for them clears them.
 */
export async function resetDatabase(db: PrismaClient): Promise<void> {
  await emptyTables(db);
  await db.profile.create({ data: { id: TEST_PROFILE_ID, name: "My profile", levelFrom: "mid", levelTo: "senior" } });
}

async function emptyTables(db: PrismaClient): Promise<void> {
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length === 0) return;
  const names = tables.map(({ tablename }) => `"${tablename}"`).join(", ");
  await db.$executeRawUnsafe(`TRUNCATE TABLE ${names} RESTART IDENTITY CASCADE`);
}
