// Proves a live deployment works (issue #14). Run it from a clone, with the
// deployment's address, the sign-in password (not its hash) and CRON_SECRET:
//
//   SMOKE_PASSWORD='…' CRON_SECRET='…' yarn smoke-test https://dossier-air.example.com
//
// It signs in, adds a skill to the profile, downloads the resume as a PDF and
// calls a schedule endpoint. It exits 1 at the first step that fails. Needs
// Chromium for Playwright once: `yarn playwright install chromium`.
// The password and the secret are never printed.

import { readFile } from "node:fs/promises";

import { chromium, type Page } from "playwright-core";

import { deploymentOrigin, isPdf, scheduleFailure, scheduleRequest } from "./deploy/smoke";

class SmokeFailure extends Error {}

function fail(message: string): never {
  throw new SmokeFailure(message);
}

function step(name: string): void {
  console.log(`✓ ${name}`);
}

/** Step 1: signs in with the password, so later steps have the session cookie. */
async function signIn(page: Page, origin: string, password: string): Promise<void> {
  await page.goto(`${origin}/login`);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 30_000 }).catch(() =>
    fail("Signing in didn't leave the sign-in page. Check that SMOKE_PASSWORD is the password whose hash is DOSSIER_PASSWORD."),
  );
  step("signed in");
}

/** Step 2: adds a uniquely named skill to the profile and checks that it shows up. */
async function addSkill(page: Page, origin: string): Promise<void> {
  const skill = `Dossier Air smoke test ${new Date().toISOString()}`;
  await page.goto(`${origin}/profile`);
  if (new URL(page.url()).pathname.startsWith("/welcome")) {
    fail("The app opened its setup guide (/welcome). Finish the guide in the app once, then run the smoke test again.");
  }
  await page.getByRole("navigation", { name: "Profile sections" }).getByRole("link", { name: /^Skills/ }).click();
  await page.getByLabel("Add a skill").fill(skill);
  await page.getByLabel("Add a skill").press("Enter");
  await page.getByRole("list", { name: "Your skills" }).getByText(skill).waitFor({ timeout: 15_000 }).catch(() =>
    fail("The skill didn't appear in the profile's skills."),
  );
  step(`added a profile entry: "${skill}" (delete it in the app when you're done)`);
}

/** Step 3: downloads the resume as a PDF and checks that the file is one. */
async function downloadResumePdf(page: Page, origin: string): Promise<void> {
  await page.goto(`${origin}/resume`);
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 60_000 }).catch(() => fail("Download PDF didn't start a download.")),
    page.getByRole("link", { name: "Download PDF" }).click(),
  ]);
  const path = await download.path();
  if (!path) fail("The PDF download didn't finish.");
  if (!isPdf(new Uint8Array(await readFile(path)))) fail("The download isn't a PDF.");
  step("downloaded the resume as a PDF");
}

/** Step 4: calls a schedule endpoint with CRON_SECRET, as Vercel does. */
async function callSchedule(origin: string, cronSecret: string): Promise<void> {
  const request = scheduleRequest(origin, cronSecret);
  const response = await fetch(request.url, { method: request.method, headers: request.headers });
  const problem = scheduleFailure(response.status, await response.text());
  if (problem) fail(problem);
  step("ran a schedule endpoint with CRON_SECRET");
}

async function main(): Promise<void> {
  const origin = deploymentOrigin(process.argv[2] ?? process.env.DOSSIER_URL ?? "");
  const password = process.env.SMOKE_PASSWORD;
  const cronSecret = process.env.CRON_SECRET;
  if (!password) fail("Set SMOKE_PASSWORD to the sign-in password (not its hash).");
  if (!cronSecret) fail("Set CRON_SECRET to the deployment's CRON_SECRET.");

  console.log(`Smoke test of ${origin}`);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await signIn(page, origin, password);
    await addSkill(page, origin);
    await downloadResumePdf(page, origin);
  } finally {
    await browser.close();
  }

  await callSchedule(origin, cronSecret);

  console.log("Smoke test passed.");
}

main().catch((error: unknown) => {
  console.error(error instanceof SmokeFailure ? `✗ ${error.message}` : error);
  process.exitCode = 1;
});
