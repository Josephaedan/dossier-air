import { readFile } from "node:fs/promises";

import { expect, test } from "./record";

import { FIRST_PROFILE, resetData, setProfileSetting, sql } from "./support";

// The theme builder (E5) and the PDF download (E5-5).
test.beforeAll(resetData);

test("builds a theme, makes it the base theme and downloads the resume as a PDF", async ({ page }) => {
  await page.goto("/resume");
  // A click before the page is live does nothing, so it's clicked until the builder opens.
  const accent = page.getByRole("radiogroup", { name: "Accent" });
  await expect(async () => {
    if (!(await accent.isVisible())) await page.getByRole("button", { name: /Make your own theme/ }).click();
    await expect(accent).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await accent.getByRole("radio", { name: "Green" }).click();
  await page.getByRole("radiogroup", { name: "Spacing" }).getByRole("radio", { name: "Compact" }).click();
  await page.getByLabel("Theme name").fill("Quiet green");
  await page.getByRole("button", { name: "Save theme" }).click();
  await expect(page.getByRole("button", { name: "Quiet green theme, in use" })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("button", { name: "Quiet green theme, in use" })).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download PDF" }).click()]);
  const pdf = await readFile((await download.path())!);
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  // Chromium's headless shell names every blob download "download", so the name is checked at the source.
  const response = await page.request.get("/api/pdf?doc=base");
  expect(response.headers()["content-disposition"]).toContain("filename*=UTF-8''Jane%20Doe%20%E2%80%93%20Resume.pdf");
});

/** A PDF's Title, which Chromium writes as a literal string or, with other than ASCII in it, as UTF-16 in hex. */
function pdfTitle(pdf: Buffer): string | null {
  const found = /\/Title\s*(?:<([0-9A-Fa-f\s]*)>|\(((?:\\[\s\S]|[^\\)])*)\))/.exec(pdf.toString("latin1"));
  if (!found) return null;
  const bytes =
    found[1] !== undefined
      ? Buffer.from(found[1].replace(/\s/g, ""), "hex")
      : Buffer.from(
          found[2].replace(/\\([0-7]{1,3}|[\s\S])/g, (_, escaped: string) =>
            /^[0-7]+$/.test(escaped) ? String.fromCharCode(parseInt(escaped, 8)) : ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" } as Record<string, string>)[escaped] ?? escaped,
          ),
          "latin1",
        );
  if (bytes[0] !== 0xfe || bytes[1] !== 0xff) return bytes.toString("latin1");
  const swapped = Buffer.from(bytes.subarray(2));
  return swapped.swap16().toString("utf16le");
}

test("a PDF's title names the person and the document, which some viewers show instead of the file name (public issue 131)", async ({ page }) => {
  const [ledgerly] = await sql<{ id: string }>(`SELECT id FROM "Application" WHERE company = 'Ledgerly' LIMIT 1`);
  const title = async (path: string) => pdfTitle(await (await page.request.get(path)).body());
  expect(await title("/api/pdf?doc=base")).toBe("Jane Doe – Resume");
  expect(await title(`/api/pdf?doc=resume&application=${ledgerly.id}`)).toBe("Jane Doe – Resume");
  expect(await title(`/api/pdf?doc=letter&application=${ledgerly.id}`)).toBe("Jane Doe – Cover letter");
});

test("Fit to one page downloads the resume itself, on one page (#328)", async ({ page }) => {
  const download = async () => (await (await page.request.get("/api/pdf?doc=base")).body()).toString("latin1");
  const pages = (pdf: string) => (pdf.match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length;
  // The demo certification's link, which no other page has: a page count alone
  // can't tell the resume from the sign-in page, which fits on one page too.
  const link = "https://verify.example.org/IDI-20481";

  // It's on unless it was turned off (#88).
  await setProfileSetting("fitBaseResume", "false");
  const unfitted = await download();
  expect(pages(unfitted)).toBeGreaterThan(1);
  expect(unfitted).toContain(link);

  await setProfileSetting("fitBaseResume", null);
  try {
    const fitted = await download();
    expect(pages(fitted)).toBe(1);
    expect(fitted).toContain(link);
  } finally {
    await setProfileSetting("fitBaseResume", null);
  }
});

test("keeps the summary's paragraphs, as typed in Profile → Summary (#277)", async ({ page }) => {
  const [{ value }] = await sql<{ value: string }>(`SELECT summary AS value FROM "Profile" WHERE id = ${FIRST_PROFILE}`);
  await sql(`UPDATE "Profile" SET summary = $1 WHERE id = ${FIRST_PROFILE}`, ["Designs calm tools for busy teams.\n\nLeads research from the first interview to the shipped screen."]);
  try {
    await page.goto("/resume");
    const summary = page.getByText(/^Designs calm tools for busy teams\./);
    await expect(summary).toHaveCSS("white-space", "pre-line");
    // Rendered text keeps the break only where the page shows it.
    expect(await summary.evaluate((element) => (element as HTMLElement).innerText)).toContain("\n");
  } finally {
    await sql(`UPDATE "Profile" SET summary = $1 WHERE id = ${FIRST_PROFILE}`, [value]);
  }
});

// The Base resume is the profile as a resume (E36-11): each part leads to where it's written.
test("leads from a part of the Base resume to its place in the profile editor, by mouse and by keyboard", async ({ page }) => {
  await page.goto("/resume");
  const resume = page.getByRole("article", { name: "Resume" });
  const role = resume.locator('[data-unit^="experience:"]').nth(1);
  const title = ((await role.locator("p").first().textContent()) ?? "").split(",")[0];
  await role.hover();
  await role.getByRole("link", { name: /^Edit in profile/ }).click();
  await expect(page).toHaveURL(/\/profile\?section=experience&profile=[^&]+&entry=/);
  // That role's card is open, and the one before it isn't.
  await expect(page.getByLabel("Role", { exact: true })).toHaveValue(title);
  await expect(page.getByRole("button", { name: /^Senior Product Designer/, expanded: false })).toBeVisible();

  // By keyboard: the header takes focus, and Tab reaches its link, to Basics.
  await page.goto("/resume");
  const header = resume.getByRole("group", { name: "Name and headline" });
  await header.focus();
  await page.keyboard.press("Tab");
  await expect(header.getByRole("link", { name: /^Edit in profile/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/profile\?section=basics&profile=/);
  await expect(page.getByRole("heading", { name: "The basics" })).toBeVisible();
});

// The controls are far longer than the window: they scroll on their own, beside the resume.
test("keeps the resume in view while its controls scroll", async ({ page }) => {
  await page.goto("/resume?panel=sections");
  const name = page.getByRole("article", { name: "Resume" }).getByText("Jane Doe").first();
  const panel = page.getByRole("complementary", { name: "Theme and sections" });
  await expect(name).toBeInViewport();
  const before = await name.boundingBox();

  const last = panel.getByRole("radio", { name: "Short address" });
  await panel.hover();
  await expect(async () => {
    await page.mouse.wheel(0, 1000);
    await expect(last).toBeInViewport({ timeout: 200 });
  }).toPass({ timeout: 10_000 });
  expect(await name.boundingBox()).toEqual(before);
  // Nothing drawn off screen, such as the copy the advice measures, makes either side scroll further than its content.
  expect(await page.evaluate(() => [scrollY, document.documentElement.scrollHeight - innerHeight])).toEqual([0, 0]);

  // The resume scrolls on its own too, down to its last part.
  await page.getByRole("article", { name: "Resume" }).hover();
  const languages = page.getByRole("article", { name: "Resume" }).locator("[data-unit]").last();
  await expect(async () => {
    await page.mouse.wheel(0, 500);
    await expect(languages).toBeInViewport({ timeout: 200 });
  }).toPass({ timeout: 10_000 });
  await expect(last).toBeInViewport();
});

// Choosing what's on it (#88): a long profile becomes a one-page resume, and the profile keeps everything.
test("takes a long profile to a one-page PDF by following the recommended cuts, after moving and hiding items by keyboard", async ({ page }, testInfo) => {
  const pagesOf = async () => ((await (await page.request.get("/api/pdf?doc=base")).body()).toString("latin1").match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length;
  await sql(
    `INSERT INTO "Experience" (id, "profileId", role, company, bullets, "startYear", "endYear", "updatedAt")
     SELECT 'long-' || n, ${FIRST_PROFILE}, 'Designer ' || n, 'Studio ' || n, $1, 2010 - n, 2011 - n, now() FROM generate_series(1, 4) AS n`,
    [Array.from({ length: 5 }, (_, index) => `Led project number ${index + 1} from the first interview to the shipped screen, with research, prototypes and a team of three`).join("\n")],
  );
  try {
    await page.goto("/resume?panel=sections");
    const help = page.getByRole("note").filter({ hasText: "over one page" });
    await expect(help).toContainText(/About \d+ lines? over one page/);
    expect(await pagesOf()).toBeGreaterThan(1);

    // By keyboard: open Experience, move a role up, and hide another.
    const resume = page.getByRole("article", { name: "Resume" });
    await page.getByRole("button", { name: /^Choose what's in Experience/ }).press("Enter");
    await page.getByRole("button", { name: "Move “Designer 2, Studio 2” up" }).press("Enter");
    await expect(resume.locator('[data-unit="experience:long-2"] ~ [data-unit="experience:long-1"]')).toHaveCount(1);
    await page.getByRole("button", { name: "Hide Designer 4, Studio 4" }).first().press("Enter");
    await expect(resume.locator('[data-unit="experience:long-4"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Put back Designer 4, Studio 4" })).toBeVisible();
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: testInfo.outputPath("over.png"), fullPage: true });

    // Every recommendation there is, one click each, until it fits.
    await expect(async () => {
      if (await help.isVisible()) await help.getByRole("button", { name: /^Hide/ }).first().click({ timeout: 2_000 });
      await expect(help).toHaveCount(0, { timeout: 200 });
    }).toPass({ timeout: 40_000, intervals: [50] });
    await expect(page.getByText(/· 1 page/)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("fits.png"), fullPage: true });

    // Kept, and the PDF agrees; the profile still has everything.
    await expect.poll(async () => (await sql<{ hidden: string | null }>(`SELECT settings->>'baseSelection' AS hidden FROM "Profile" WHERE id = ${FIRST_PROFILE}`))[0].hidden).toContain("long-4");
    await page.reload();
    await expect(page.getByText(/· 1 page/)).toBeVisible();
    await expect(help).toHaveCount(0);
    expect(await pagesOf()).toBe(1);
    expect((await sql(`SELECT id FROM "Experience" WHERE id LIKE 'long-%' AND bullets LIKE '%number 5%'`)).length).toBe(4);
  } finally {
    await sql(`DELETE FROM "Experience" WHERE id LIKE 'long-%'`);
    await setProfileSetting("baseSelection", null);
  }
});
