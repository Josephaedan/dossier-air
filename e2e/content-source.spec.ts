import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "./record";

import { fakeGitHub, inFakeGitHub, resetData, sql } from "./support";

// Content source (#22): defaults to Dossier Air; switching to Git repository
// reveals repository, branch, content path, scoped token, and Sync from portfolio.
// The repository is the fake GitHub (e2e/fake-github.mts, DOSSIER_GITHUB_TEST_BASE_URL). Proposed
// changes (#24): an edit is marked in the editor and goes to the repository as one pull request.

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

const ACME = ["---", "role: Senior Engineer", "company: Acme Corp", "startDate: Jan 2022", "endDate: Present", "featured: true", "---", "", "- Built the sync engine", ""].join("\n");

/** Connects the fake repository (holding one role) and syncs it into the Public profile. */
async function connectAndSync(page: Page) {
  await inFakeGitHub("reset", { files: { "content/experience/acme.md": ACME } });
  await page.goto("/settings?section=public");
  await page.getByRole("radio", { name: /Git repository/i }).click();
  await page.getByLabel("Repository", { exact: true }).fill("octocat/portfolio");
  await page.getByLabel("Branch").fill("main");
  await page.getByLabel("Content path").fill("content");
  // A token saved earlier is kept; otherwise enter one.
  if (await page.getByLabel("Repository token").count()) await page.getByLabel("Repository token").fill("github_pat_e2e_secret");
  await page.getByRole("button", { name: "Save content source" }).click();
  // The sync button shows as soon as Git is chosen, so wait for the save itself: leaving the page sooner can lose it.
  await expect(page.getByText("Content source saved.")).toBeVisible();
  await syncFromPortfolio(page);
}

async function syncFromPortfolio(page: Page) {
  await page.goto("/settings?section=public");
  await page.getByRole("button", { name: "Sync from portfolio" }).click();
  await expect(page.getByRole("button", { name: "Sync from portfolio" })).toBeEnabled();
}

test("names a file the sync couldn't read, and drops the note once it's fixed (#93)", async ({ page }) => {
  await connectAndSync(page);
  await expect(page.getByRole("list", { name: "Sync warnings" })).toHaveCount(0);

  // Neither a role nor a company: nothing to show for it.
  const broken = ACME.replace("role: Senior Engineer\ncompany: Acme Corp\n", "");
  await inFakeGitHub("reset", { files: { "content/experience/acme.md": ACME, "content/experience/globex.md": broken } });
  await syncFromPortfolio(page);
  const warnings = page.getByRole("list", { name: "Sync warnings" });
  await expect(warnings.getByRole("listitem")).toHaveText(["Skipped content/experience/globex.md: missing required role or company."]);
  await expect(page.getByText(/^Imported 1 experience/)).toBeVisible();
  await expectAccessible(page);
  await warnings.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/sync-warnings.png" });

  await inFakeGitHub("reset", { files: { "content/experience/acme.md": ACME } });
  await syncFromPortfolio(page);
  await expect(page.getByText(/^Imported 1 experience/)).toBeVisible();
  await expect(warnings).toHaveCount(0);
});

/** Changes the synced role's title in the profile editor. */
async function editRole(page: Page, from: string, to: string) {
  await page.goto("/profile?section=experience");
  await page.getByRole("button", { name: new RegExp(`^${from}`) }).click();
  await page.getByLabel("Role", { exact: true }).fill(to);
  await page.getByLabel("Role", { exact: true }).blur();
  await expect(page.getByText("Saved just now")).toBeVisible();
}

/** The editor, reloaded until the background job has noticed the edit and opened the pull request. */
async function expectProposedChange(page: Page, role: string) {
  const banner = page.getByRole("region", { name: "Proposed changes" });
  await expect(async () => {
    await page.reload();
    await expect(banner.getByRole("link", { name: /Pull request #1/ })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(banner).toContainText("1 edited");
  await expect(page.getByRole("button", { name: new RegExp(`^${role}`) })).toContainText("Proposed change");
  return banner;
}

test("an edit of a synced role is marked as a Proposed change and goes to GitHub as a pull request", async ({ page }) => {
  await connectAndSync(page);
  await expect(async () => {
    await page.goto("/profile?section=experience");
    await expect(page.getByRole("button", { name: /^Senior Engineer/ })).toBeVisible({ timeout: 2_000 });
  }).toPass();

  await editRole(page, "Senior Engineer", "Staff Engineer");
  const banner = await expectProposedChange(page, "Staff Engineer");
  await expect(banner.getByRole("link", { name: /Pull request #1/ })).toHaveAttribute("href", /\/pull\/1$/);
  await expectAccessible(page);

  const github = await fakeGitHub();
  expect(github.pulls.filter((pull) => pull.state === "open")).toHaveLength(1);
  const file = github.files["dossier-air/proposed-changes"]["content/experience/acme.md"];
  expect(file).toContain("role: Staff Engineer");
  // What Dossier Air doesn't model, and the dates as written, stay in the file.
  expect(file).toContain("featured: true");
  expect(file).toContain("startDate: Jan 2022");
  expect(github.files.main["content/experience/acme.md"]).toBe(ACME);
  expect(await page.content()).not.toContain("github_pat_e2e_secret");

  await page.screenshot({ path: "test-results/proposed-change-marked.png", fullPage: false });

  // The pull request is closed without merging: the next sync turns the edit down.
  await inFakeGitHub("close/1");
  await syncFromPortfolio(page);
  await page.goto("/profile?section=experience");
  await expect(page.getByRole("button", { name: /^Senior Engineer/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Staff Engineer/ })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Proposed changes" })).toHaveCount(0);
  await expect(page.getByText("Proposed change", { exact: true })).toHaveCount(0);
});

test("merging the pull request clears the marks at the next sync and keeps the edit", async ({ page }) => {
  await connectAndSync(page);
  await expect(async () => {
    await page.goto("/profile?section=experience");
    await expect(page.getByRole("button", { name: /^Senior Engineer/ })).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await editRole(page, "Senior Engineer", "Principal Engineer");
  await expectProposedChange(page, "Principal Engineer");

  await inFakeGitHub("merge/1");
  await syncFromPortfolio(page);
  await page.goto("/profile?section=experience");
  await expect(page.getByRole("button", { name: /^Principal Engineer/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Proposed changes" })).toHaveCount(0);
  await expect(page.getByText("Proposed change", { exact: true })).toHaveCount(0);
});

test("shows what GitHub refused, keeps the edit, and sends it when Try again is pressed", async ({ page }) => {
  await connectAndSync(page);
  await expect(async () => {
    await page.goto("/profile?section=experience");
    await expect(page.getByRole("button", { name: /^Senior Engineer/ })).toBeVisible({ timeout: 2_000 });
  }).toPass();
  // A token without the Pull requests permission: GitHub says no.
  await inFakeGitHub("fail", { status: 403 });

  await editRole(page, "Senior Engineer", "Staff Engineer");

  const banner = page.getByRole("region", { name: "Proposed changes" });
  await expect(async () => {
    await page.reload();
    await expect(banner.getByRole("alert")).toContainText("Contents and Pull requests permission", { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: /^Staff Engineer/ })).toContainText("Proposed change");
  expect(await page.content()).not.toContain("github_pat_e2e_secret");
  await page.screenshot({ path: "test-results/proposed-change-error.png" });

  // The same note, with its button, under Settings.
  await page.goto("/settings?section=public");
  const settingsBanner = page.getByRole("region", { name: "Proposed changes" });
  await expect(settingsBanner.getByRole("alert")).toContainText("Pull requests permission");
  await settingsBanner.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/proposed-change-settings.png" });

  await inFakeGitHub("fail", { status: null });
  await settingsBanner.getByRole("button", { name: "Try again" }).click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("region", { name: "Proposed changes" }).getByRole("link", { name: /Pull request #1/ })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole("region", { name: "Proposed changes" }).getByRole("alert")).toHaveCount(0);
  expect((await fakeGitHub()).files["dossier-air/proposed-changes"]["content/experience/acme.md"]).toContain("role: Staff Engineer");
});
