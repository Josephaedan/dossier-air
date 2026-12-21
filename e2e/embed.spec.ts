import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import type { Page } from "@playwright/test";

import { expect, test } from "./record";
import { resetData } from "./support";

// Embed script (#21, ADR-0009): split into two focused tests so each stays
// comfortably under the recording timeout.
// 1. Settings snippet + static site mount + Latest resume PDF + real
//    cross-origin tailoring SSE -> Match notes -> PDF download.
// 2. Mocked 429 rate-limit and 503 paused budget UI states.

test.beforeEach(resetData);
test.afterAll(resetData);

async function startStaticServer(html: () => string): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(html());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

async function enablePublicResumeForOrigin(page: Page, baseURL: string | undefined, origin: string): Promise<string> {
  await page.goto("/settings?section=public");
  await expect(page.getByRole("heading", { name: "Public resume" })).toBeVisible();
  await page.getByRole("switch", { name: "Let Visitors get your resume" }).click();
  await expect(page.getByRole("heading", { name: "Embed on your site" })).toBeVisible();
  await expect(page.getByText(/^Rendered /)).toBeVisible({ timeout: 30_000 });

  const snippet = (await page.locator("code", { hasText: "/api/public/embed.js" }).textContent())?.trim() ?? "";
  expect(snippet).toBe(`<script src="${baseURL}/api/public/embed.js" async></script>`);
  await expect(page.getByRole("button", { name: "Copy snippet" })).toBeVisible();

  await page.getByLabel("Site address").fill(origin);
  await page.getByRole("button", { name: "Add" }).click();
  await expect(page.getByRole("list", { name: "Allowed sites" })).toContainText(origin);
  return snippet;
}

async function mockTailorError(page: Page, origin: string, status: number, body: Record<string, unknown>) {
  await page.unroute("**/api/public/tailor");
  await page.route("**/api/public/tailor", async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": origin,
          "access-control-allow-methods": "POST, OPTIONS",
          "access-control-allow-headers": "Content-Type",
        },
      });
      return;
    }
    await route.fulfill({
      status,
      headers: { "access-control-allow-origin": origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  });
}

test("embeds the Public resume on a static site and streams tailored Match notes and PDF", async ({
  page,
  browser,
  baseURL,
}) => {
  let snippet = "";
  const staticSite = await startStaticServer(
    () => `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Static Portfolio</title></head>
  <body>${snippet}</body>
</html>`,
  );
  const visitorContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    snippet = await enablePublicResumeForOrigin(page, baseURL, staticSite.origin);

    const visitorPage = await visitorContext.newPage();
    await visitorPage.goto(staticSite.origin);

    const embedHost = visitorPage.locator(".dossier-air-embed");
    await expect(embedHost).toBeVisible();

    const latestLink = embedHost.getByRole("link", { name: /Download latest resume/i });
    await expect(latestLink).toBeVisible();
    const latestHref = await latestLink.getAttribute("href");
    expect(latestHref).toBe(`${baseURL}/api/public/resume`);

    const latestResponse = await visitorContext.request.get(latestHref!, { headers: { origin: staticSite.origin } });
    expect(latestResponse.status()).toBe(200);
    expect(latestResponse.headers()["content-type"]).toBe("application/pdf");

    await expect(
      embedHost.getByText(
        "Your job posting is shared with the resume owner so they know who is hiring. No personal details or IP address are stored.",
      ),
    ).toBeVisible();

    await embedHost.getByLabel("Tailor for a role").fill("Senior TypeScript Engineer at Ledgerly\n- TypeScript\n- PostgreSQL");
    await embedHost.getByRole("button", { name: "Tailor resume" }).click();

    await expect(embedHost.getByRole("heading", { name: "Match notes" })).toBeVisible({ timeout: 45_000 });
    const tailoredLink = embedHost.getByRole("link", { name: /Download tailored resume/i });
    await expect(tailoredLink).toBeVisible();
    const tailoredHref = await tailoredLink.getAttribute("href");
    expect(tailoredHref).toContain(`${baseURL}/api/public/tailor/`);

    const tailoredResponse = await visitorContext.request.get(tailoredHref!, { headers: { origin: staticSite.origin } });
    expect(tailoredResponse.status()).toBe(200);
    expect(tailoredResponse.headers()["content-type"]).toBe("application/pdf");

    await visitorPage.close();
  } finally {
    await visitorContext.close();
    await staticSite.close();
  }
});

test("shows clear UI messages and Latest resume links for 429 rate limits and 503 paused budget", async ({
  page,
  browser,
  baseURL,
}) => {
  let snippet = "";
  const staticSite = await startStaticServer(
    () => `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Static Portfolio</title></head>
  <body>${snippet}</body>
</html>`,
  );
  const visitorContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    snippet = await enablePublicResumeForOrigin(page, baseURL, staticSite.origin);

    const visitorPage = await visitorContext.newPage();
    await visitorPage.goto(staticSite.origin);
    const embedHost = visitorPage.locator(".dossier-air-embed");
    await expect(embedHost).toBeVisible();
    await embedHost.getByLabel("Tailor for a role").fill("Senior TypeScript Engineer at Ledgerly");

    await mockTailorError(visitorPage, staticSite.origin, 429, {
      error: "Too many tailoring requests.",
      kind: "rate-limit",
      retryAfterSeconds: 120,
    });
    await embedHost.getByRole("button", { name: "Tailor resume" }).click();
    await expect(embedHost.getByText("Rate limit reached")).toBeVisible();
    await expect(embedHost.getByText("Try again in 2 minutes.")).toBeVisible();
    await expect(embedHost.locator("[data-da-status]").getByRole("link", { name: /Download latest resume/i })).toHaveAttribute(
      "href",
      `${baseURL}/api/public/resume`,
    );

    await mockTailorError(visitorPage, staticSite.origin, 503, {
      paused: true,
      kind: "paused",
      error: "The monthly Visitor budget has been reached.",
      latestResumeUrl: `${baseURL}/api/public/resume`,
      resetsAt: "2027-01-01T00:00:00.000Z",
    });
    await embedHost.getByRole("button", { name: "Tailor resume" }).click();
    await expect(embedHost.getByText("Tailoring is paused for now")).toBeVisible();
    await expect(embedHost.getByText("The monthly Visitor budget has been reached.")).toBeVisible();
    await expect(embedHost.locator("[data-da-status]").getByRole("link", { name: /Download latest resume/i })).toHaveAttribute(
      "href",
      `${baseURL}/api/public/resume`,
    );

    await visitorPage.close();
  } finally {
    await visitorContext.close();
    await staticSite.close();
  }
});
