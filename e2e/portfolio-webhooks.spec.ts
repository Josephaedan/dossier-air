import { createHmac } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./record";

import { FAKE_JOBS_PORT, fakeWebhookPosts, resetData, sql } from "./support";

// Profile changed webhooks (#28): Owner lists deploy-hook URLs under
// Settings → Public resume, sees the generated signing secret once, edits the
// Public profile, verifies the fake receiver gets a signed `profile.changed`
// POST, sees failures with last attempt and retry note, and removes hooks.

test.beforeAll(resetData);
test.afterAll(async () => {
  await sql(`DELETE FROM "PortfolioWebhook"`);
});

test("adds webhook URLs, delivers a signed profile.changed POST after edits, shows failures, and removes hooks", async ({
  page,
  context,
}) => {
  const beforeCount = (await fakeWebhookPosts()).length;
  const okUrl = `http://localhost:${FAKE_JOBS_PORT}/webhook-sink`;
  const failUrl = `http://localhost:${FAKE_JOBS_PORT}/missing-webhook`;

  await page.goto("/settings?section=public");
  await expect(page.getByRole("heading", { name: "Profile changed webhooks" })).toBeVisible();
  await expect(page.getByText("No webhooks configured yet.")).toBeVisible();

  // Turn the Public resume on so Content API changes trigger webhooks.
  const toggle = page.getByRole("switch", { name: "Let Visitors get your resume" });
  if ((await toggle.getAttribute("aria-checked")) !== "true") {
    await toggle.click();
    await expect(page.getByRole("combobox", { name: "Public profile" })).toBeVisible();
  }

  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByLabel("Webhook URL").fill(okUrl);
  await page.getByRole("button", { name: "Add webhook" }).click();
  await expect(page.getByText(/shown only once/i)).toBeVisible();
  await page.getByRole("button", { name: "Copy secret" }).click();
  await expect(page.getByText("Signing secret copied.")).toBeVisible();
  const secret = await page.evaluate(() => navigator.clipboard.readText());
  expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText(secret)).toHaveCount(0);

  // Add a second URL that returns 404 to verify failure reporting doesn't block healthy webhooks.
  await page.getByLabel("Webhook URL").fill(failUrl);
  await page.getByRole("button", { name: "Add webhook" }).click();
  await page.getByRole("button", { name: "Done" }).click();

  const list = page.getByRole("list", { name: "Profile changed webhooks" });
  await expect(list).toContainText(okUrl);
  await expect(list).toContainText(failUrl);

  // Edit the Public profile's headline; wait for the folded webhook delivery.
  await page.goto("/profile?section=basics");
  await page.getByRole("link", { name: /^Headline and summary/ }).click();
  const headline = page.getByLabel("Headline", { exact: true });
  await headline.fill("Staff Design Systems Engineer");
  await headline.blur();

  await expect.poll(async () => (await fakeWebhookPosts()).length, { timeout: 30_000 }).toBeGreaterThan(beforeCount);
  const [post] = (await fakeWebhookPosts()).slice(-1);
  expect(post.event).toBe("profile.changed");
  expect(JSON.parse(post.body)).toMatchObject({ event: "profile.changed" });

  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(post.signature ?? "");
  expect(match).not.toBeNull();
  const expected = createHmac("sha256", secret).update(`${match![1]}.${post.body}`).digest("hex");
  expect(match![2]).toBe(expected);

  // Settings reflects both the successful delivery and the 404 failure with retry guidance.
  await page.goto("/settings?section=public");
  await expect(page.getByText(/Delivered /)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/The webhook answered 404/)).toBeVisible();
  await expect(page.getByText(/Retries on the next change\./)).toBeVisible();

  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(
    violations
      .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
      .map((violation) => violation.id),
  ).toEqual([]);

  // Remove both webhooks cleanly.
  await page.getByRole("button", { name: `Remove ${okUrl}` }).click();
  await page.getByRole("button", { name: `Remove ${failUrl}` }).click();
  await expect(page.getByText("No webhooks configured yet.")).toBeVisible();
});
