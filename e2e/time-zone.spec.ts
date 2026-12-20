import { expect, test } from "@playwright/test";

import { resetData, sql } from "./support";

// The Owner's time zone (A5): taken from the browser the first time Settings is opened, then theirs to change.
test.use({ timezoneId: "Asia/Tokyo" });
test.beforeAll(resetData);

test("takes the browser's time zone at first, and saves a change to it", async ({ page }) => {
  await page.goto("/settings?section=data");
  const zone = page.getByRole("combobox", { name: "Your time zone" });
  await expect(zone).toHaveValue("Asia/Tokyo");
  await zone.scrollIntoViewIfNeeded();
  await page.screenshot({ path: process.env.E2E_SHOTS ? `${process.env.E2E_SHOTS}/time-zone-default.png` : undefined });

  await zone.selectOption("Europe/Berlin");
  await expect.poll(async () => (await sql<{ value: string }>(`SELECT value FROM "Setting" WHERE key = 'timeZone'`))[0]?.value).toContain("Europe/Berlin");
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Your time zone" })).toHaveValue("Europe/Berlin");
  await page.screenshot({ path: process.env.E2E_SHOTS ? `${process.env.E2E_SHOTS}/time-zone-changed.png` : undefined });
});
