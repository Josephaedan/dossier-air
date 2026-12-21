import "server-only";

import type { LaunchOptions } from "playwright-core";

// PDFs are printed by Chromium. On Vercel the functions have no browser
// installed, so they launch the serverless build from @sparticuz/chromium,
// which Vercel's file tracing ships with the PDF functions only (next.config.ts).
// Everywhere else (the Docker image, a developer's machine) the browser
// Playwright installed is used, as before.

/** Launch options for the Chromium that prints PDFs. */
export async function browserLaunchOptions(): Promise<LaunchOptions> {
  if (!process.env.VERCEL) {
    // Docker gives /dev/shm only 64 MB.
    return { args: ["--disable-dev-shm-usage"] };
  }
  const { default: chromium } = await import("@sparticuz/chromium");
  return { executablePath: await chromium.executablePath(), args: chromium.args, headless: true };
}
