import { spawn, type ChildProcess } from "node:child_process";

import { Client } from "pg";

import { expect, test } from "./record";
import { appEnv } from "./support";

// Onboarding (/setup) on deployments of its own: a Blob store with nothing in
// it, no database and only SETUP_PASSWORD set, as Vercel's deploy button leaves
// them. Two servers share the store, as two of Vercel's instances do.

const PORTS = [3101, 3102] as const;
const BLOB_PORT = 3103;
const PREVIEW_PORT = 3104;
const SETUP_PASSWORD = "only-for-this-once";
const PASSWORD = "my own long password";

const databaseUrl = () => {
  const url = new URL(appEnv().DATABASE_URL);
  url.pathname = "/dossier_onboarding_e2e";
  return url.toString();
};

/** Runs SQL, and says how many rows it gave. */
async function query(url: string, text: string): Promise<number> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(text)).rowCount ?? 0;
  } finally {
    await client.end();
  }
}

const running: ChildProcess[] = [];

async function start(args: string[], env: Record<string, string>, ready: string): Promise<void> {
  running.push(spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: "ignore" }));
  await expect(async () => {
    expect((await fetch(ready, { redirect: "manual" })).status).toBeLessThan(500);
  }).toPass({ timeout: 45_000 });
}

test.use({ storageState: { cookies: [], origins: [] } });

test.beforeAll(async () => {
  if (!(await query(appEnv().DATABASE_URL, "SELECT 1 FROM pg_database WHERE datname = 'dossier_onboarding_e2e'"))) await query(appEnv().DATABASE_URL, "CREATE DATABASE dossier_onboarding_e2e");
  await query(databaseUrl(), "DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await start(["e2e/fake-blob.mts"], { FAKE_BLOB_PORT: String(BLOB_PORT) }, `http://localhost:${BLOB_PORT}/health`);
  await Promise.all(
    [...PORTS, PREVIEW_PORT].map((port) =>
      start(
        ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)],
        // Set but empty, so an .env file doesn't fill them in.
        { ...appEnv(), DATABASE_URL: "", DOSSIER_PASSWORD: "", DOSSIER_SECRET: "", SETUP_PASSWORD, VERCEL_BLOB_API_URL: `http://127.0.0.1:${BLOB_PORT}`, PORT: String(port), VERCEL_ENV: port === PREVIEW_PORT ? "preview" : "production" },
        `http://localhost:${port}/setup`,
      ),
    ),
  );
});

// The database stays, and is emptied by the next run: dropping one waits for Postgres' checkpoint, which can take minutes.
test.afterAll(() => {
  for (const child of running) child.kill();
});

test("a new deployment is set up in the browser, once", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const [first, second] = PORTS.map((port) => `http://localhost:${port}`);

  await test.step("everything leads to setup, which needs the temporary password", async () => {
    await page.goto(`${first}/applications`);
    await expect(page).toHaveURL(`${first}/setup`);
    expect((await page.request.get(`${first}/api/export`)).status()).toBe(503);
    await page.getByLabel("Temporary password", { exact: true }).fill("a guess");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("That's not the temporary password")).toBeVisible();
    await page.getByLabel("Temporary password", { exact: true }).fill(SETUP_PASSWORD);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { name: "Two things and you're in" })).toBeVisible();
  });

  await test.step("a connection is tested before anything is saved", async () => {
    await page.getByRole("tab", { name: "Another database" }).click();
    await page.getByLabel("Connection string").fill("postgresql://postgres:x@localhost:1/none");
    await page.getByRole("button", { name: "Connect" }).click();
    await expect(page.getByText("The database didn't answer")).toBeVisible();
    await expect(page.getByLabel("Dossier Air password", { exact: true })).toBeHidden();

    // As Supabase gives it: a placeholder in the string, and the password on its own.
    const url = new URL(databaseUrl());
    const password = decodeURIComponent(url.password);
    url.password = "PLACEHOLDER";
    await page.getByLabel("Connection string").fill(url.toString().replace("PLACEHOLDER", "[YOUR-PASSWORD]"));
    await page.getByLabel("Database password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Connect" }).click();
    await expect(page.getByText("Connected to localhost")).toBeVisible();
  });

  await test.step("the temporary password can't become the real one", async () => {
    await page.getByLabel("Dossier Air password", { exact: true }).fill(SETUP_PASSWORD);
    await page.getByLabel("Same password again", { exact: true }).fill(SETUP_PASSWORD);
    await page.getByRole("button", { name: "Finish setup" }).click();
    await expect(page.getByText("Choose a different password from the temporary one.")).toBeVisible();
  });

  await test.step("finishing creates the tables and opens the setup guide, signed in", async () => {
    await page.getByLabel("Dossier Air password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Show Dossier Air password" }).click();
    await expect(page.getByLabel("Dossier Air password", { exact: true })).toHaveAttribute("type", "text");
    await page.getByLabel("Same password again", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Finish setup" }).click();
    await expect(page).toHaveURL(new RegExp(`^${first}/welcome`), { timeout: 60_000 });
  });

  await test.step("the other server knows, setup is closed, and only the new password signs in", async () => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const visitor = await context.newPage();
    await visitor.goto(`${second}/setup`);
    await expect(visitor).toHaveURL(`${second}/login`);
    await visitor.getByLabel("Password", { exact: true }).fill(SETUP_PASSWORD);
    await visitor.getByRole("button", { name: "Sign in" }).click();
    await expect(visitor.getByRole("alert").filter({ hasText: "not the password" })).toBeVisible();
    await visitor.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await visitor.getByRole("button", { name: "Sign in" }).click();
    await expect(visitor).toHaveURL(new RegExp(`^${second}/(welcome.*)?$`));
    await context.close();
  });

  await test.step("a preview that shares the store stays out of it (#80)", async () => {
    const preview = `http://localhost:${PREVIEW_PORT}`;
    await page.goto(`${preview}/login`);
    await expect(page).toHaveURL(`${preview}/setup`);
    await expect(page.getByRole("heading", { name: "This is a preview" })).toBeVisible();
    await expect(page.getByRole("textbox")).toHaveCount(0);
    expect((await page.request.get(`${preview}/api/export`)).status()).toBe(503);
  });
});
