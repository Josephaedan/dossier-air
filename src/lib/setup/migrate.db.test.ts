import { execFileSync } from "node:child_process";

import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";

import { testDatabaseUrl } from "@/test/db";

import { checkDatabase, migrateDatabase, shippedMigrations } from "./migrate";

const databaseUrl = (name: string) => {
  const url = new URL(testDatabaseUrl());
  url.pathname = `/${name}`;
  return url.toString();
};
const NAME = "dossier_setup_migrate_test";
const FOREIGN = "dossier_setup_foreign_test";

async function run<Row extends object>(url: string, text: string): Promise<Row[]> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<Row>(text)).rows;
  } finally {
    await client.end();
  }
}

/** An empty database, kept between runs: dropping one waits for Postgres' checkpoint, which can take minutes. */
async function emptyDatabase(name: string): Promise<void> {
  const found = await run(testDatabaseUrl(), `SELECT 1 FROM pg_database WHERE datname = '${name}'`);
  if (found.length === 0) await run(testDatabaseUrl(), `CREATE DATABASE ${name}`);
  await run(databaseUrl(name), "DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
}

/** Everything about the tables that Prisma's own run and ours could disagree on. */
const shape = (url: string) =>
  run(
    url,
    `SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name <> '_prisma_migrations' ORDER BY 1, 2`,
  );
const indexes = (url: string) => run(url, "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY 1");
/** What Prisma keeps about each migration, checksum included: `migrate deploy` doesn't compare it, but `migrate dev` does. */
const record = (url: string) => run(url, `SELECT migration_name, checksum, applied_steps_count, finished_at IS NOT NULL AS finished FROM "_prisma_migrations" ORDER BY 1`);

beforeAll(async () => {
  await emptyDatabase(NAME);
  await emptyDatabase(FOREIGN);
}, 60_000);

describe("migrateDatabase", () => {
  it("leaves the same tables as `prisma migrate deploy`, and a record Prisma accepts", async () => {
    const url = databaseUrl(NAME);
    await checkDatabase(url);
    expect(await run(url, "SELECT 1 FROM pg_tables WHERE schemaname = 'public'")).toEqual([]);

    const all = (await shippedMigrations()).length;
    expect(await migrateDatabase(url)).toEqual({ applied: all });
    expect(await shape(url)).toEqual(await shape(testDatabaseUrl()));
    expect(await indexes(url)).toEqual(await indexes(testDatabaseUrl()));
    expect(await record(url)).toEqual(await record(testDatabaseUrl()));

    // Run again, it has nothing to do; so does Prisma's own, on the next deploy.
    expect(await migrateDatabase(url)).toEqual({ applied: 0 });
    const output = execFileSync("yarn", ["prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: "" }, encoding: "utf8", shell: process.platform === "win32" });
    expect(output).toContain("No pending migrations to apply");
  }, 120_000);

  it("carries on where an interrupted setup stopped", async () => {
    const url = databaseUrl(NAME);
    const last = (await shippedMigrations()).at(-1)!.name;
    await run(url, `DELETE FROM "_prisma_migrations" WHERE migration_name = '${last}'`);
    // Its tables are there, so applying it again fails, whole: nothing is recorded for it.
    await expect(migrateDatabase(url)).rejects.toThrow(last);
    expect(await run(url, `SELECT 1 FROM "_prisma_migrations" WHERE migration_name = '${last}'`)).toEqual([]);
  });

  it("refuses a database with something else in it, and leaves it alone", async () => {
    const url = databaseUrl(FOREIGN);
    await run(url, "CREATE TABLE theirs (id int)");
    await expect(checkDatabase(url)).rejects.toThrow("already has tables");
    await expect(migrateDatabase(url)).rejects.toThrow("already has tables");
    expect(await run(url, "SELECT tablename FROM pg_tables WHERE schemaname = 'public'")).toEqual([{ tablename: "theirs" }]);
  });

  it("says in plain words why it can't connect", async () => {
    await expect(checkDatabase(databaseUrl("dossier_no_such_database"))).rejects.toThrow("no database with that name");
    const wrong = new URL(databaseUrl(NAME));
    wrong.password = "wrong";
    await expect(checkDatabase(wrong.toString())).rejects.toThrow(/refused the user name or password/);
  });
});
