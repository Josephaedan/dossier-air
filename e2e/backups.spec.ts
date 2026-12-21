import { writeFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import { backupPath } from "../src/lib/backup-paths";
import { IMPORT_MAX_BYTES } from "../src/lib/import-limits";

import { putBlob, resetBlobs, resetData, routeBrowserBlobUploads } from "./support";

// Issue #12: backups are kept in private Blob storage. Settings → Data and backups lists them, downloads one,
// restores one, and takes a file too big for a request body through the Blob store first.
// The screenshots are attached to the test's report (testInfo.attach), where CI keeps them.
const NIGHTLY = "dossier-backup-nightly-2026-12-20-030000.json";

test.beforeAll(async () => {
  await resetData();
  await resetBlobs();
});

test("lists a backup, downloads it, and restores it", async ({ page }, testInfo) => {
  const exported = await (await page.request.get("/api/export")).text();
  await putBlob(backupPath(NIGHTLY), exported, new Date("2026-12-20T03:00:00Z"));

  await page.goto("/settings?section=data");
  const list = page.getByRole("list", { name: "Backups" });
  await expect(list).toContainText(NIGHTLY);
  await list.scrollIntoViewIfNeeded();
  await testInfo.attach("backups-list.png", { body: await page.screenshot(), contentType: "image/png" });

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: `Download ${NIGHTLY}` }).click()]);
  expect(download.suggestedFilename()).toBe(NIGHTLY);

  await page.getByRole("button", { name: `Restore ${NIGHTLY}` }).click();
  const dialog = page.getByRole("alertdialog", { name: "Restore this backup?" });
  await expect(dialog).toContainText("Your data is replaced by this backup, from 20 December 2026");
  await testInfo.attach("backups-restore-confirm.png", { body: await page.screenshot(), contentType: "image/png" });
  await dialog.getByRole("button", { name: "Restore and replace" }).click();

  await expect(page.getByText(/^Restored\. Your previous data is backed up as dossier-backup-before-import-/)).toBeVisible({ timeout: 30_000 });
  // The data it replaced is a backup now, too, listed beside the one restored.
  await expect(page.getByRole("list", { name: "Backups" }).getByRole("listitem")).toHaveCount(2);
});

test("takes a file bigger than a request body through the Blob store, then previews it", async ({ page }, testInfo) => {
  await routeBrowserBlobUploads(page);
  const exported = await (await page.request.get("/api/export")).text();
  // Valid JSON with trailing spaces: an export over the 10 MB a request body takes.
  const bigFile = testInfo.outputPath("dossier-export-big.json");
  await writeFile(bigFile, exported + " ".repeat(IMPORT_MAX_BYTES + 1 - Buffer.byteLength(exported)));

  await page.goto("/settings?section=data");
  await page.waitForLoadState("networkidle");
  await page.locator("input[type=file]").setInputFiles(bigFile);
  const dialog = page.getByRole("alertdialog", { name: "Replace everything with this export?" });
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  await testInfo.attach("large-import-preview.png", { body: await page.screenshot(), contentType: "image/png" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
});
