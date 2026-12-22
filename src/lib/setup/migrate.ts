import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { Client } from "pg";

import { ConnectionProblem } from "./connection";

// Creates the tables from inside the app, for a database chosen in onboarding.
// Prisma's command line isn't part of a deployed function, so this applies the
// same files and keeps the same record (_prisma_migrations) that `prisma migrate
// deploy` reads, which takes over on later deploys (scripts/vercel-build.ts).

/** The advisory lock `prisma migrate deploy` takes. */
const PRISMA_LOCK = 72_707_369;

const RECORD_TABLE = `CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
  "id" VARCHAR(36) PRIMARY KEY NOT NULL,
  "checksum" VARCHAR(64) NOT NULL,
  "finished_at" TIMESTAMPTZ,
  "migration_name" VARCHAR(255) NOT NULL,
  "logs" TEXT,
  "rolled_back_at" TIMESTAMPTZ,
  "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "applied_steps_count" INTEGER NOT NULL DEFAULT 0
)`;

export type Migration = { name: string; sql: string; checksum: string };

/** The migrations shipped with the app, oldest first (next.config.ts adds them to /setup's function,
 * so the build needn't guess the files from here: it would add the whole project). */
export async function shippedMigrations(folder = path.join(process.cwd(), "prisma", "migrations")): Promise<Migration[]> {
  const names = (await readdir(/* turbopackIgnore: true */ folder, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  if (names.length === 0) throw new Error("No migrations were shipped with the app.");
  return Promise.all(
    names.map(async (name) => {
      const bytes = await readFile(/* turbopackIgnore: true */ path.join(folder, name, "migration.sql"));
      return { name, sql: bytes.toString("utf8"), checksum: createHash("sha256").update(bytes).digest("hex") };
    }),
  );
}

/** Opens a connection, or says what's wrong with it in words an Owner can act on. */
async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
  // A dropped connection also fails the query that was running, which is where it's handled.
  client.on("error", () => {});
  try {
    await client.connect();
    return client;
  } catch (error) {
    await client.end().catch(() => {});
    throw new ConnectionProblem(connectionMessage(error));
  }
}

export function connectionMessage(error: unknown): string {
  const { code, message = "" } = error as { code?: string; message?: string };
  if (code === "28P01" || code === "28000" || /password authentication failed|tenant or user not found/i.test(message)) return "The database refused the user name or password. Copy the connection string again, with the password in it.";
  if (code === "3D000") return "The server answered, but it has no database with that name.";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "No server was found at that address. Check the host in the connection string.";
  if (/certificate|self.signed/i.test(message)) return "The database's security certificate couldn't be verified.";
  if (/does not support SSL/i.test(message)) return "The database doesn't accept encrypted connections, which it needs to over the internet.";
  return "The database didn't answer. Check that it's running and accepts connections from anywhere.";
}

type DatabaseCheck = { applied: Set<string> };

/** Whether the database can hold the app's tables: empty, or already the app's own. */
async function inspect(client: Client, migrations: Migration[]): Promise<DatabaseCheck> {
  const { rows } = await client.query<{ version: number; can_create: boolean; record: boolean; tables: number }>(`
    SELECT current_setting('server_version_num')::int AS version,
      has_schema_privilege(current_user, 'public', 'CREATE') AS can_create,
      to_regclass('public."_prisma_migrations"') IS NOT NULL AS record,
      (SELECT count(*)::int FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')) AS tables`);
  const [found] = rows;
  if (found.version < 140_000) throw new ConnectionProblem("That database runs an old version of PostgreSQL. Dossier Air needs version 14 or later.");
  if (!found.can_create) throw new ConnectionProblem("That database user isn't allowed to create tables. Use the database's owner.");
  if (!found.record) {
    if (found.tables > 0) throw new ConnectionProblem("That database already has tables from something else. Create an empty one for Dossier Air.");
    return { applied: new Set() };
  }
  const record = await client.query<{ migration_name: string; finished: boolean }>(
    `SELECT migration_name, finished_at IS NOT NULL AS finished FROM public."_prisma_migrations" WHERE rolled_back_at IS NULL`,
  );
  const known = new Set(migrations.map(({ name }) => name));
  if (record.rows.some((row) => !known.has(row.migration_name))) {
    throw new ConnectionProblem("That database belongs to another app, or to a newer version of Dossier Air. Create an empty one instead.");
  }
  if (record.rows.some((row) => !row.finished)) throw new ConnectionProblem("An earlier setup of that database stopped halfway. Create an empty one instead.");
  return { applied: new Set(record.rows.map((row) => row.migration_name)) };
}

/** Checks that the database can be used, without changing it. */
export async function checkDatabase(directUrl: string): Promise<void> {
  const migrations = await shippedMigrations();
  const client = await connect(directUrl);
  try {
    await inspect(client, migrations);
  } finally {
    await client.end().catch(() => {});
  }
}

/** Applies every migration the database doesn't have yet, each in one transaction with its record, so stopping halfway is safe to repeat. */
export async function migrateDatabase(directUrl: string): Promise<{ applied: number }> {
  const migrations = await shippedMigrations();
  const client = await connect(directUrl);
  try {
    const lock = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1::bigint) AS locked", [PRISMA_LOCK]);
    if (!lock.rows[0].locked) throw new ConnectionProblem("That database is being set up right now. Try again in a minute.");
    const { applied } = await inspect(client, migrations);
    await client.query("SET search_path TO public");
    await client.query(RECORD_TABLE);
    const pending = migrations.filter(({ name }) => !applied.has(name));
    for (const migration of pending) {
      try {
        // One message, so a far-away database costs one round trip per migration. Names and checksums are the app's own.
        await client.query(
          `BEGIN;\n${migration.sql}\n;INSERT INTO "_prisma_migrations" (id, checksum, migration_name, finished_at, applied_steps_count) VALUES ('${randomUUID()}', '${migration.checksum}', '${migration.name}', now(), 1);\nCOMMIT;`,
        );
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw new Error(`Migration ${migration.name} failed: ${(error as Error).message}`, { cause: error });
      }
    }
    await closeSupabaseApi(client);
    return { applied: pending.length };
  } finally {
    await client.end().catch(() => {});
  }
}

/** Supabase serves the public schema over its own web API to these roles, which would go around the app's sign-in. */
async function closeSupabaseApi(client: Client): Promise<void> {
  const { rows } = await client.query<{ rolname: string }>("SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')");
  for (const { rolname } of rows) {
    await client.query(`
      REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "${rolname}";
      REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM "${rolname}";
      ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM "${rolname}";
      ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM "${rolname}";`);
  }
}
