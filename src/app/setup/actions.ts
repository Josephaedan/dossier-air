"use server";

import { randomBytes } from "node:crypto";

import { z } from "zod";

import { ActionError, publicAction } from "@/lib/action";
import { hashPassword } from "@/lib/auth/password-hash";
import { startSession } from "@/lib/auth/session";
import { createPrismaClient } from "@/lib/database";
import { logServerError } from "@/lib/log";
import { closeSetup, openSetup, setupIsOpen, trySetupPassword } from "@/lib/setup/access";
import { ConnectionProblem, parseConnection, type DatabaseConnection } from "@/lib/setup/connection";
import { checkDatabase, migrateDatabase } from "@/lib/setup/migrate";
import { createSavedSetup, type SavedSetup } from "@/lib/setup/saved-setup";
import { setupStatus } from "@/lib/setup/state";
import { rememberSavedSetup } from "@/lib/setup/values";

import { migrationDatabaseUrl } from "../../../scripts/deploy/migration-url";
import { seedBuiltIns } from "../../../prisma/seed/built-ins";
import { SIGN_IN_PASSWORD_MIN_LENGTH, setupMessages } from "./messages";

// Onboarding (/setup): open until the setup is saved, and only to whoever knows
// SETUP_PASSWORD. Every action checks both itself.

async function requireNotSetUp(): Promise<void> {
  const status = await setupStatus();
  if (status === "ready") throw new ActionError(setupMessages.alreadyDone);
  if (status !== "needs-setup") throw new ActionError(setupMessages.storageError);
}

async function requireOpenSetup(): Promise<void> {
  await requireNotSetUp();
  if (!(await setupIsOpen())) throw new ActionError(setupMessages.expired);
}

/** The database to use: the deployment's own when it has one, otherwise what was pasted. */
function chosenDatabase({ connection, databasePassword }: { connection: string; databasePassword: string }): DatabaseConnection & { fromEnv: boolean } {
  const own = process.env.DATABASE_URL?.trim();
  if (!own) return { ...parseConnection(connection, databasePassword), fromEnv: false };
  return { url: own, directUrl: migrationDatabaseUrl(process.env) ?? own, fromEnv: true };
}

/** Runs database work, turning a problem the Owner can fix into its message. */
async function withDatabase<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ConnectionProblem) throw new ActionError(error.message);
    logServerError("setting up the database", error);
    throw new ActionError(setupMessages.databaseFailed);
  }
}

/** Opens onboarding with SETUP_PASSWORD. */
export const enterSetup = publicAction(z.object({ password: z.string().max(1000) }), async ({ password }) => {
  await requireNotSetUp();
  const result = trySetupPassword(password);
  if (result === "paused") throw new ActionError(setupMessages.paused);
  if (result === "wrong") throw new ActionError(setupMessages.wrongPassword);
  await openSetup();
});

const database = { connection: z.string().max(4000), databasePassword: z.string().max(1000) };

/** Tries a connection without changing the database, and says which server answered. */
export const testDatabase = publicAction(z.object(database), async (input) => {
  await requireOpenSetup();
  return withDatabase(async () => {
    const { url, directUrl } = chosenDatabase(input);
    await checkDatabase(directUrl);
    return { host: new URL(url).hostname };
  });
});

/** Creates the tables, saves the setup and signs in. Nothing is saved until the database is ready, so a failure can be tried again. */
export const finishSetup = publicAction(
  z.object({ ...database, password: z.string().min(SIGN_IN_PASSWORD_MIN_LENGTH).max(1000) }),
  async ({ password, ...input }) => {
    await requireOpenSetup();
    // The temporary password also stands in Vercel's settings, so it can't stay the real one.
    if (trySetupPassword(password) === "ok") throw new ActionError(setupMessages.samePassword);

    const used = await withDatabase(async () => {
      const chosen = chosenDatabase(input);
      await migrateDatabase(chosen.directUrl);
      const db = createPrismaClient(chosen.url);
      try {
        await seedBuiltIns(db);
      } finally {
        await db.$disconnect();
      }
      return chosen;
    });

    const setup: SavedSetup = {
      version: 1,
      passwordHash: await hashPassword(password),
      secret: randomBytes(32).toString("base64url"),
      databaseUrl: used.fromEnv ? null : used.url,
      directUrl: used.fromEnv ? null : used.directUrl,
    };
    if (!(await createSavedSetup(setup))) throw new ActionError(setupMessages.alreadyDone);
    rememberSavedSetup(setup);
    await closeSetup();
    await startSession({ persistent: false });
  },
);
