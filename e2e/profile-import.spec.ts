import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "./record";

import { docxWith } from "../src/test/resume-files";

import { FIRST_PROFILE, resetData, sql } from "./support";

// Importing a profile from a resume file (E4-10), with the fake AI server:
// reading, the preview, merging and replacing.
test.beforeEach(resetData);

const RESUME = docxWith([
  "John Doe",
  "Design Lead in Utrecht · robin@example.com",
  "Experience",
  "Design Lead, Acme Payments, Utrecht, March 2021 – present",
  "Payouts for online marketplaces, 60 people",
  "Led the redesign of the payout flow",
  "Skills: Figma",
  "Languages: Dutch (native)",
]);

async function readResume(page: Page) {
  await page.goto("/profile");
  await page.getByRole("link", { name: "Import from a resume" }).click();
  await expect(page).toHaveURL(/\/profile\/import\?profile=/);
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Your resume, as PDF, Word (.docx) or Markdown (.md)").setInputFiles({
    name: "resume.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: Buffer.from(RESUME),
  });
  await page.getByRole("button", { name: "Read my resume →" }).click();
  await expect(page.getByRole("heading", { name: "Here's what your resume says" })).toBeFocused();
}

test("says which files it takes", async ({ page }) => {
  await page.goto("/profile/import");
  await page.waitForLoadState("networkidle");
  const file = page.getByLabel("Your resume, as PDF, Word (.docx) or Markdown (.md)");
  await file.setInputFiles({ name: "resume.png", mimeType: "image/png", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]) });
  await page.getByRole("button", { name: "Read my resume →" }).click();
  await expect(page.getByText("Choose a PDF, a Word (.docx) or a Markdown (.md) file.")).toBeVisible();
  await file.setInputFiles({ name: "resume.md", mimeType: "text/markdown", buffer: Buffer.from("# John Doe") });
  await page.getByRole("button", { name: "Read my resume →" }).click();
  await expect(page.getByText("There's hardly any text in that file. Choose the one with your whole resume.")).toBeVisible();
});

test("reads a resume, shows what it found and merges it into the profile", async ({ page }) => {
  await readResume(page);
  await expect(page).toHaveURL(/\/profile\/import\?profile=[^&]+&job=/);
  const preview = page.locator("section", { has: page.getByRole("heading", { name: "Experience" }) });
  await expect(preview).toContainText("Design Lead · Acme Payments");
  await expect(preview).toContainText("Payouts for online marketplaces, 60 people");
  await expect(preview).toContainText("Led the redesign of the payout flow");
  // "Service design" isn't in the file.
  await expect(page.locator("li", { hasText: "Service design" })).toContainText("check");
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical")).toEqual([]);

  await page.getByRole("button", { name: "Merge into my profile" }).click();
  await expect(page).toHaveURL(/\/profile\?profile=/);
  await expect(page.getByText(/^Added to your profile: 1 role, 0 projects, 0 degrees, 2 skills, 1 language, 0 references\./)).toBeVisible();
  // The reading went when it was used: Back says so and offers a new file, instead of waiting for it.
  await page.goBack();
  await expect(page.getByText("This is no longer kept: it was used or deleted.")).toBeVisible();
  await page.getByRole("button", { name: "← Choose another file" }).click();
  await expect(page.getByLabel("Your resume, as PDF, Word (.docx) or Markdown (.md)")).toBeVisible();
  await page.goto("/profile");
  // What the resume says wins; the demo profile's other roles stay.
  await expect(page.getByLabel("Full name")).toHaveValue("John Doe");
  await page.goto("/profile?section=experience");
  await expect(page.getByRole("button", { name: /^Design Lead.*Acme Payments/, expanded: false })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Senior Product Designer.*Northwind/, expanded: false })).toBeVisible();
});

test("shows what the merge would change against the profile before it's merged", async ({ page }, testInfo) => {
  await readResume(page);
  await expect(page.getByRole("heading", { name: "What would change in your profile" })).toBeVisible();
  // The role the resume adds is new; the demo profile's other role isn't in the resume, so a merge keeps it and a replace drops it.
  await expect(page.locator("li", { hasText: "Design Lead · Acme Payments" })).toBeVisible();
  // What a merge keeps is folded into one row; opening it lists the role.
  const kept = page.locator("summary", { hasText: /not in the resume · stays? as/ }).first();
  await expect(kept).toBeVisible();
  await kept.click();
  await expect(page.locator("li", { hasText: "Senior Product Designer · Northwind" }).last()).toBeVisible();
  const shot = testInfo.outputPath("preview.png");
  await page.screenshot({ path: shot, fullPage: true });
  await testInfo.attach("preview", { path: shot, contentType: "image/png" });
  // Replace previews dropping the role the resume doesn't have.
  await page.getByRole("group", { name: "Preview" }).getByRole("button", { name: "Replace" }).click();
  await expect(page.locator("li", { hasText: "Senior Product Designer · Northwind" })).toContainText("Removed:");
  // The buttons follow the preview.
  await expect(page.getByRole("button", { name: "Replace my profile…" })).toBeVisible();
  const replaced = testInfo.outputPath("preview-replace.png");
  await page.screenshot({ path: replaced, fullPage: true });
  await testInfo.attach("preview-replace", { path: replaced, contentType: "image/png" });
});

test("shows a changed role beside the profile's, with what differs marked", async ({ page }, testInfo) => {
  // The profile's role becomes the resume's one, with its own dates and bullets.
  await sql(
    `UPDATE "Experience" SET role = 'Design Lead', company = 'Acme Payments', "startYear" = 2021, "startMonth" = 3, "endYear" = 2024, "endMonth" = 8, current = false,
       bullets = E'Led the redesign of the checkout flow\nHired and mentored three designers'
     WHERE id = (SELECT id FROM "Experience" WHERE "profileId" = ${FIRST_PROFILE} ORDER BY sort LIMIT 1)`,
  );
  await readResume(page);
  const role = page.locator("li", { hasText: "Design Lead · Acme Payments" }).filter({ has: page.getByRole("table") });
  await expect(role).toContainText("Changed:");
  await expect(role.getByRole("columnheader", { name: "In your profile" })).toBeVisible();
  await expect(role.locator("del", { hasText: "checkout" })).toBeVisible();
  await expect(role.locator("ins", { hasText: "payout" }).first()).toBeVisible();
  const shot = testInfo.outputPath("changed.png");
  await role.screenshot({ path: shot });
  await testInfo.attach("changed", { path: shot, contentType: "image/png" });
});

test("replaces the profile after asking", async ({ page }) => {
  await readResume(page);
  await page.getByRole("button", { name: "Replace my profile…" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Replace my profile" }).click();
  await expect(page).toHaveURL(/\/profile\?profile=/);
  await page.goto("/profile?section=experience");
  // One role card; the profile switcher's menu button is expanded-able too (E24-2).
  await expect(page.locator("main button[aria-expanded]:not([aria-haspopup])")).toHaveCount(1);
  await expect(page.getByRole("button", { name: /^Design Lead.*Acme Payments/, expanded: false })).toBeVisible();
});

for (const { mode, start, busy, says } of [
  { mode: "merge", start: "Merge into my profile", busy: "Merging…", says: "Adding what was read to your profile" },
  { mode: "replace", start: "Replace my profile…", busy: "Replacing…", says: "Clearing your profile and filling it from the resume" },
]) {
  test(`shows a ${mode} is under way until the profile opens (#86)`, async ({ page }, testInfo) => {
    await readResume(page);
    // A server far from its database: the answer to the click takes a while.
    await page.route("**/profile/import**", async (route) => {
      if (route.request().method() === "POST") await new Promise((resolve) => setTimeout(resolve, 3000));
      await route.continue();
    });
    await page.getByRole("button", { name: start }).click();
    if (mode === "replace") await page.getByRole("alertdialog").getByRole("button", { name: "Replace my profile" }).click();
    await expect(page.getByRole("button", { name: busy })).toHaveAttribute("aria-busy", "true");
    await expect(page.getByRole("status").filter({ hasText: says })).toBeVisible();
    await expect(page.getByRole("button", { name: "Choose another file" })).toHaveAttribute("aria-disabled", "true");
    const shot = testInfo.outputPath(`${mode}.png`);
    await page.screenshot({ path: shot });
    await testInfo.attach(mode, { path: shot, contentType: "image/png" });
    await expect(page).toHaveURL(/\/profile\?profile=/);
  });
}

test("reads a PDF too: Dossier's own base resume", async ({ page }) => {
  const pdf = await (await page.request.get("/api/pdf?doc=base")).body();
  await page.goto("/profile/import");
  // A file chosen before the page has hydrated is lost, and "Read my resume" stays off.
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Your resume, as PDF, Word (.docx) or Markdown (.md)").setInputFiles({ name: "resume.pdf", mimeType: "application/pdf", buffer: pdf });
  await page.getByRole("button", { name: "Read my resume →" }).click();
  await expect(page.getByRole("heading", { name: "Here's what your resume says" })).toBeVisible();
});

test("reads Markdown too", async ({ page }) => {
  const markdown = [
    "# John Doe",
    "Design Lead in Utrecht · [robin@example.com](mailto:robin@example.com)",
    "",
    "## Experience",
    "### Design Lead, **Acme Payments**, Utrecht, March 2021 – present",
    "- Led the redesign of the payout flow",
    "",
    "**Skills:** Figma · **Languages:** Dutch (native)",
  ].join("\n");
  await page.goto("/profile/import");
  // A file chosen before the page has hydrated is lost, and "Read my resume" stays off.
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Your resume, as PDF, Word (.docx) or Markdown (.md)").setInputFiles({ name: "resume.md", mimeType: "text/markdown", buffer: Buffer.from(markdown) });
  await page.getByRole("button", { name: "Read my resume →" }).click();
  await expect(page.getByRole("heading", { name: "Here's what your resume says" })).toBeVisible();
  const preview = page.locator("section", { has: page.getByRole("heading", { name: "Experience" }) });
  await expect(preview).toContainText("Design Lead · Acme Payments");
  await expect(preview).toContainText("Led the redesign of the payout flow");
});
