import { expect, test } from "./record";

import { resetData, sql } from "./support";

// Leads (#20, ADR-0010): each Tailored resume request leaves a Lead with no
// Visitor data. The Owner sees a dashboard badge for unseen Leads, opens
// /leads, turns a Lead into a Draft Application in one step (reusing the
// posting already read), and deletes a second Lead.

test.beforeAll(resetData);
test.afterAll(resetData);

const POSTING = `Ledgerly: Senior Product Designer, Payments
Amsterdam (hybrid, 3 days in office) · €75,000–€90,000

What we're looking for
- 5+ years of product design
- Strong prototyping skills in Figma`;

test("records a Lead from a Visitor tailoring request, badges the dashboard, converts to a Draft Application and deletes another Lead", async ({
  page,
  baseURL,
  playwright,
}) => {
  const visitor = await playwright.request.newContext({ baseURL });

  // Turn on the Public resume so Visitors can tailor it.
  await page.goto("/settings?section=public");
  const toggle = page.getByRole("switch", { name: "Let Visitors get your resume" });
  if ((await toggle.getAttribute("aria-checked")) !== "true") {
    await toggle.click();
    await expect(page.getByText(/^Rendered /)).toBeVisible({ timeout: 30_000 });
  }
  await expect(
    page.getByText(
      /Your job posting is read by AI and shared with the resume owner, who may keep it, so leave out anything private\. Your IP address isn't stored with it; a scrambled code made from it limits how often you can ask\./,
    ),
  ).toBeVisible();

  // A Visitor (no session cookie) sends a tailoring request for Ledgerly.
  const tailored = await visitor.post("/api/public/tailor", {
    data: { posting: POSTING },
    headers: { "content-type": "application/json" },
  });
  expect(tailored.status()).toBe(200);
  const stream = await tailored.text();
  expect(stream).toContain("event: result");
  await visitor.dispose();

  // Seed a second, older Lead so we can also test Delete on its own row.
  await sql(
    `INSERT INTO "Lead" (id, company, "companyKey", day, role, title, "postingText", requests, "createdAt", "updatedAt")
     VALUES ('lead-to-delete', 'Contoso', 'contoso', '2026-12-20', 'Staff Engineer', 'Staff Engineer · Contoso', 'Second posting text', 1, now() - interval '1 day', now() - interval '1 day')`,
  );

  // Dashboard shows the unseen Leads badge link.
  await page.goto("/");
  const badge = page.getByRole("link", { name: "2 new leads" });
  await expect(badge).toBeVisible();
  await expect(badge).toHaveAttribute("href", "/leads");

  // Navigating to /leads displays both Leads and marks them seen (accessibility is covered in e2e/accessibility.spec.ts).
  await badge.click();
  await expect(page).toHaveURL(/\/leads$/);
  await expect(page.getByRole("heading", { level: 1, name: "Leads" })).toBeVisible();
  const ledgerlyRow = page.getByRole("listitem").filter({ hasText: "Ledgerly" });
  const contosoRow = page.getByRole("listitem").filter({ hasText: "Contoso" });
  await expect(ledgerlyRow).toBeVisible();
  await expect(contosoRow).toBeVisible();

  // Delete the second Lead.
  await contosoRow.getByRole("button", { name: "Delete" }).click();
  await expect(contosoRow).toHaveCount(0);

  // Turn Ledgerly into a Draft Application in one step, reusing the posting already read.
  await ledgerlyRow.getByRole("button", { name: "Turn into application" }).click();
  await expect(page).toHaveURL(/\/applications\/[^/]+$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Ledgerly");
  const [app] = await sql<{ status: string; postingText: string }>(
    `SELECT status, "postingText" FROM "Application" WHERE company = 'Ledgerly' ORDER BY "createdAt" DESC LIMIT 1`,
  );
  expect(app?.status).toBe("DRAFT");
  expect(app?.postingText).toContain("5+ years of product design");
});
