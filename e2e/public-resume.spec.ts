import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "./record";

import { checkLatestResume, checkTailoring } from "../scripts/deploy/smoke-visitor";
import { resetData, sql } from "./support";

// The Public resume (#15): off until the Owner turns it on in Settings; then a
// Visitor, who never signs in, gets the Latest resume PDF from the public
// address; it's rendered again when the Public fields change, and a browser on
// a site that isn't allowed is refused. Off again, the address is gone. The
// "Visitor" here is a request context without Dossier's cookie.

test.beforeAll(resetData);
test.afterAll(resetData);

async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical").map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join("; ")}`)).toEqual([]);
}

const renderedAt = async () => (await sql<{ value: string }>(`SELECT value FROM "Setting" WHERE key = 'latestResumeRenderedAt'`))[0]?.value ?? null;

test("turns the Public resume on, serves the Latest resume to a Visitor, re-renders it on a change, limits browsers to allowed sites and goes off again", async ({ page, baseURL, playwright }) => {
  const visitor = await playwright.request.newContext({ baseURL });

  // Off by default: the address answers as if it didn't exist.
  expect((await visitor.get("/api/public/resume")).status()).toBe(404);

  await page.goto("/settings?section=public");
  await expect(page.getByRole("heading", { name: "Public resume" })).toBeVisible();
  const toggle = page.getByRole("switch", { name: "Let Visitors get your resume" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("combobox", { name: "Public profile" })).toHaveCount(0);

  // Turning it on renders the Latest resume.
  await toggle.click();
  await expect(page.getByRole("combobox", { name: "Public profile" })).toBeVisible();
  await expect(page.getByText(/^Rendered /)).toBeVisible({ timeout: 30_000 });
  const first = await renderedAt();
  expect(first).not.toBeNull();

  // Phone and street address are hidden until ticked.
  const fields = page.getByRole("group", { name: "Public fields" });
  await expect(fields.getByRole("checkbox", { name: "Phone number" })).not.toBeChecked();
  await expect(fields.getByRole("checkbox", { name: "Street address" })).not.toBeChecked();
  await expect(fields.getByRole("checkbox", { name: "Email address" })).toBeChecked();
  await expectAccessible(page);

  // A Visitor gets the stored PDF without signing in.
  const latest = await visitor.get("/api/public/resume");
  expect(latest.status()).toBe(200);
  expect(latest.headers()["content-type"]).toBe("application/pdf");
  expect((await latest.body()).subarray(0, 5).toString()).toBe("%PDF-");

  // Allowing the phone number renders it again, and replaces the stored PDF.
  await fields.getByRole("checkbox", { name: "Phone number" }).check();
  await expect.poll(renderedAt, { timeout: 30_000 }).not.toBe(first);
  expect((await visitor.get("/api/public/resume")).status()).toBe(200);

  // Editing the Public profile's content renders it again in the background, a few seconds later.
  const afterPhone = await renderedAt();
  await page.goto("/profile?section=basics");
  await page.getByRole("link", { name: /^Headline and summary/ }).click();
  const headline = page.getByLabel("Headline", { exact: true });
  await headline.fill("Design Systems Lead");
  await headline.blur();
  await expect.poll(renderedAt, { timeout: 60_000 }).not.toBe(afterPhone);
  await page.goto("/settings?section=public");

  // It's the Base resume Visitors get (#88): what's hidden there goes from it too, a few seconds later.
  const links = async () => (await (await visitor.get("/api/public/resume")).body()).toString("latin1");
  const certification = "https://verify.example.org/IDI-20481";
  expect(await links()).toContain(certification);
  await page.getByRole("link", { name: "Base resume", exact: true }).last().click();
  await page.locator('[data-unit^="certification:"]').first().hover();
  await page.locator('[data-unit^="certification:"]').first().getByRole("button", { name: /^Hide/ }).click();
  await expect.poll(async () => (await links()).includes(certification), { timeout: 60_000 }).toBe(false);
  await page.goto("/settings?section=public");

  // The monthly budget.
  const budget = page.getByLabel("Monthly Visitor budget (US dollars)");
  await expect(budget).toHaveValue("5");
  await budget.fill("12.5");
  await budget.blur();
  await expect.poll(async () => (await sql<{ value: string }>(`SELECT value FROM "Setting" WHERE key = 'visitorBudgetUsd'`))[0]?.value).toBe("12.5");

  // A browser on a site that isn't allowed is refused; the Owner's site, once added, is answered.
  const from = (origin: string) => visitor.get("/api/public/resume", { headers: { origin } });
  expect((await from("https://me.example")).status()).toBe(403);
  await page.getByLabel("Site address").fill("https://me.example");
  // Exact: the Profile changed webhooks section on the same page has an "Add webhook" button (#28).
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("list", { name: "Allowed sites" })).toContainText("https://me.example");
  const allowed = await from("https://me.example");
  expect(allowed.status()).toBe(200);
  expect(allowed.headers()["access-control-allow-origin"]).toBe("https://me.example");
  expect((await from("https://evil.example")).status()).toBe(403);

  // Off again: the address is gone.
  await toggle.click();
  await expect(page.getByRole("combobox", { name: "Public profile" })).toHaveCount(0);
  await expect.poll(async () => (await visitor.get("/api/public/resume")).status()).toBe(404);
  await visitor.dispose();
});

// The smoke test's Visitor steps (#92), against this production build. It runs last: tailoring counts towards the hourly limit.
test("the smoke test's Visitor steps are skipped while the Public resume is off, and pass once it's on", async ({ page, baseURL }) => {
  await resetData();
  expect(await checkLatestResume(baseURL!)).toEqual({ status: "off" });
  expect(await checkTailoring(baseURL!)).toEqual({ status: "off" });

  await page.goto("/settings?section=public");
  await page.getByRole("switch", { name: "Let Visitors get your resume" }).click();
  await expect(page.getByText(/^Rendered /)).toBeVisible({ timeout: 30_000 });
  expect(await checkLatestResume(baseURL!)).toEqual({ status: "passed" });
  expect(await checkTailoring(baseURL!)).toEqual({ status: "passed" });
});
