import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "./record";

import { resetData, sql } from "./support";

// Content source (#22): defaults to Dossier Air; switching to Git repository
// reveals repository, branch, content path, scoped token, and Sync from portfolio.
// Note: end-to-end sync against a live repository requires wiring a fake GitHub
// server to DOSSIER_GITHUB_TEST_BASE_URL in the Playwright webServer config;
// HTTP round-trip sync is covered in src/lib/content-source/sync.db.test.ts.

test.beforeAll(resetData);
test.afterAll(resetData);

async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(
    violations
      .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
      .map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join("; ")}`),
  ).toEqual([]);
}

test("switches Content source between Dossier Air and Git repository and stores the token encrypted", async ({ page }) => {
  await page.goto("/settings?section=public");
  await expect(page.getByRole("heading", { name: "Content source" })).toBeVisible();
  await expect(page.getByRole("radio", { name: /Dossier Air/i })).toBeChecked();
  await expect(page.getByLabel("Repository", { exact: true })).toHaveCount(0);

  await page.getByRole("radio", { name: /Git repository/i }).click();
  await page.getByLabel("Repository", { exact: true }).fill("octocat/portfolio");
  await page.getByLabel("Branch").fill("main");
  await page.getByLabel("Content path").fill("content");
  await page.getByLabel("Repository token").fill("github_pat_e2e_secret");
  await page.getByRole("button", { name: "Save content source" }).click();

  await expect(page.getByText("Token saved")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sync from portfolio" })).toBeVisible();
  await expectAccessible(page);

  const stored = await sql<{ key: string; value: string }>(
    `SELECT key, value FROM "Setting" WHERE key IN ('contentSource', 'contentSourceRepo', 'contentSourceBranch', 'contentSourcePath', 'contentSourceTokenEnc')`,
  );
  const byKey = Object.fromEntries(stored.map((row) => [row.key, row.value]));
  expect(byKey.contentSource).toBe("git");
  expect(byKey.contentSourceRepo).toBe("octocat/portfolio");
  expect(byKey.contentSourceBranch).toBe("main");
  expect(byKey.contentSourcePath).toBe("content");
  expect(byKey.contentSourceTokenEnc).toMatch(/^v1\./);
  expect(byKey.contentSourceTokenEnc).not.toContain("github_pat_e2e_secret");

  // Reloading keeps the saved state without leaking the token.
  await page.reload();
  await expect(page.getByRole("radio", { name: /Git repository/i })).toBeChecked();
  await expect(page.getByLabel("Repository", { exact: true })).toHaveValue("octocat/portfolio");
  await expect(page.getByText("Token saved")).toBeVisible();
  expect(await page.content()).not.toContain("github_pat_e2e_secret");

  // Clearing the token and returning to Dossier Air resets cleanly.
  await page.getByRole("radio", { name: /Dossier Air/i }).click();
  await page.getByRole("button", { name: "Save content source" }).click();
  await expect(page.getByLabel("Repository", { exact: true })).toHaveCount(0);
});
