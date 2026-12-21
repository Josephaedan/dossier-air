import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "./record";

import { resetData, sql } from "./support";

// Monthly Visitor budget (#18, ADR-0009): Settings → Public resume shows this
// month's spend and a progress bar, pauses tailoring with a link to the Latest
// resume once spent, and clears the pause when the Owner raises the budget.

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

function currentUtcMonth(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

test("shows monthly Visitor spend, pauses at the budget limit, and unpauses when the budget is raised", async ({ page, baseURL, playwright }) => {
  const visitor = await playwright.request.newContext({ baseURL });
  const month = currentUtcMonth();

  await page.goto("/settings?section=public");
  await expect(page.getByRole("heading", { name: "Public resume" })).toBeVisible();

  const toggle = page.getByRole("switch", { name: "Let Visitors get your resume" });
  await toggle.click();
  await expect(page.getByLabel("Monthly Visitor budget (US dollars)")).toHaveValue("5");
  await expect(page.getByText(/\$0\.00 of \$5\.00 spent this month · resets /)).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Monthly Visitor budget used" })).toHaveAttribute("aria-valuenow", "0");

  // Seed $1.25 of Visitor usage in the current UTC month.
  await sql(
    `INSERT INTO "VisitorUsage" (id, month, task, provider, model, "inputTokens", "outputTokens", "costMicroUsd")
     VALUES ($1, $2, 'tailor-resume', 'OPENAI', 'gpt-4o', 200000, 75000, 1250000)`,
    ["vis-usage-1", month],
  );
  await page.reload();
  await expect(page.getByText(/\$1\.25 of \$5\.00 spent this month · resets /)).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Monthly Visitor budget used" })).toHaveAttribute("aria-valuenow", "25");
  await expect(page.getByRole("note")).toHaveCount(0);
  await expectAccessible(page);

  // Reach the $5.00 budget: UI shows paused and /api/public/tailor responds 503 paused.
  await sql(
    `INSERT INTO "VisitorUsage" (id, month, task, provider, model, "inputTokens", "outputTokens", "costMicroUsd")
     VALUES ($1, $2, 'tailor-resume', 'OPENAI', 'gpt-4o', 700000, 200000, 3750000)`,
    ["vis-usage-2", month],
  );
  await page.reload();
  await expect(page.getByText(/\$5\.00 of \$5\.00 spent this month · resets /)).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Monthly Visitor budget used" })).toHaveAttribute("aria-valuenow", "100");
  await expect(page.getByRole("note")).toContainText(/Paused until /);
  await expectAccessible(page);

  const paused = await visitor.post("/api/public/tailor", {
    data: { posting: "Senior Backend Engineer at Northwind" },
  });
  expect(paused.status()).toBe(503);
  expect(await paused.json()).toMatchObject({
    paused: true,
    kind: "paused",
    latestResumeUrl: expect.stringMatching(/\/api\/public\/resume$/),
    resetsAt: expect.any(String),
  });

  // Raise the budget to $10.00: paused note disappears and progress drops to 50%.
  const budget = page.getByLabel("Monthly Visitor budget (US dollars)");
  await budget.fill("10");
  await budget.blur();
  await expect(page.getByText(/\$5\.00 of \$10\.00 spent this month · resets /)).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Monthly Visitor budget used" })).toHaveAttribute("aria-valuenow", "50");
  await expect(page.getByRole("note")).toHaveCount(0);

  await visitor.dispose();
});
