import { expect, test } from "./record";

import { connectFakeGoogle, fakeGoogle, forgetGoogle, resetData } from "./support";

// Resume import from a Google Doc (D1), with the fake Google's Drive and the
// fake AI: the link is read through the connection, the Drive permission is
// asked for only then, and the preview is the same as for a file.

const DOC_LINK = "https://docs.google.com/document/d/e2e-resume-doc-1/edit?usp=sharing";
const PRIVATE_DOC_LINK = "https://docs.google.com/document/d/e2e-private-doc-1/edit";
const DRIVE = "https://www.googleapis.com/auth/drive.readonly";

test.beforeEach(async () => {
  await resetData();
  await forgetGoogle();
});
test.afterAll(forgetGoogle);

test("without a Google connection, says to download the Doc as a PDF", async ({ page }) => {
  await page.goto("/profile/import");
  await page.waitForLoadState("networkidle");
  await expect(page.getByLabel("Or a Google Docs link")).toHaveAccessibleDescription(/File → Download → PDF/);
  await page.getByLabel("Or a Google Docs link").fill(DOC_LINK);
  await page.getByRole("button", { name: "Read my resume →" }).click();
  await expect(page.getByText("Google isn't connected, so Dossier Air can't read that Doc.", { exact: false })).toBeVisible();
  await expect(page.getByText("File → Download → PDF", { exact: false }).first()).toBeVisible();
});

test("asks for reading Docs the first time, then reads the Doc like a file", async ({ page }) => {
  await connectFakeGoogle(page);
  // Connecting for Gmail and Calendar didn't ask for Drive.
  expect((await fakeGoogle()).granted).not.toContain(DRIVE);

  await page.goto("/profile/import");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Or a Google Docs link").fill(DOC_LINK);
  await page.getByRole("button", { name: "Read my resume →" }).click();
  await page.getByRole("link", { name: "Allow reading Google Docs" }).click();
  // Google's consent comes back to the import screen.
  await expect(page).toHaveURL(/\/profile\/import/);
  await expect(page.getByLabel("Or a Google Docs link")).toBeVisible();
  expect((await fakeGoogle()).granted).toContain(DRIVE);

  await page.getByLabel("Or a Google Docs link").fill(DOC_LINK);
  await page.getByRole("button", { name: "Read my resume →" }).click();
  await expect(page.getByRole("heading", { name: "Here's what your resume says" })).toBeFocused();
  await expect(page).toHaveURL(/\/profile\/import\?profile=[^&]+&job=/);
  const preview = page.locator("section", { has: page.getByRole("heading", { name: "Experience" }) });
  await expect(preview).toContainText("Design Lead · Acme Payments");
  await expect(preview).toContainText("Led the redesign of the payout flow");
});

test("refuses a Doc Google won't show, and a link that isn't a Doc", async ({ page }) => {
  await connectFakeGoogle(page);
  await page.goto("/profile/import");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Or a Google Docs link").fill(PRIVATE_DOC_LINK);
  await page.getByRole("button", { name: "Read my resume →" }).click();
  await page.getByRole("link", { name: "Allow reading Google Docs" }).click();
  await expect(page).toHaveURL(/\/profile\/import/);

  await page.getByLabel("Or a Google Docs link").fill(PRIVATE_DOC_LINK);
  await page.getByRole("button", { name: "Read my resume →" }).click();
  await expect(page.getByText("Dossier Air couldn't read that Doc.", { exact: false })).toBeVisible();

  await page.getByLabel("Or a Google Docs link").fill("https://example.com/resume.pdf");
  await page.getByRole("button", { name: "Read my resume →" }).click();
  await expect(page.getByText("That isn't a Google Docs link.", { exact: false })).toBeVisible();
});

test("refuses a file and a link given together", async ({ page }) => {
  await page.goto("/profile/import");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Your resume, as PDF, Word (.docx) or Markdown (.md)").setInputFiles({ name: "resume.md", mimeType: "text/markdown", buffer: Buffer.from("# John Doe") });
  await page.getByLabel("Or a Google Docs link").fill(DOC_LINK);
  await page.getByRole("button", { name: "Read my resume →" }).click();
  await expect(page.getByText("Choose either your resume file or a Google Docs link, not both.")).toBeVisible();
});
