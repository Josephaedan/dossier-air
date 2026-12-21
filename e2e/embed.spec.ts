import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import type { Page } from "@playwright/test";

import { expect, test } from "./record";
import { resetData } from "./support";

// Embed script (#21, ADR-0009): split into focused tests so each stays
// comfortably under the recording timeout.
// 1. Embed page snippet + static site mount + Latest resume PDF + real
//    cross-origin tailoring SSE -> Match notes -> PDF download.
// 2. Mocked 429 rate-limit and 503 paused budget UI states.
// 3. Sidebar -> Embed -> change the appearance -> the preview follows -> save ->
//    a static site shows the saved look, with the Dossier Air footer bottom right.
// 4. "Match my site" takes a static site's look, and its own --dossier-* variables win.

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

/** Settings → Public resume: on, with the static site allowed to call it. */
async function enablePublicResumeForOrigin(page: Page, origin: string): Promise<void> {
  await page.goto("/settings?section=public");
  await expect(page.getByRole("heading", { name: "Public resume" })).toBeVisible();
  await page.getByRole("switch", { name: "Let Visitors get your resume" }).click();
  await expect(page.getByText(/^Rendered /)).toBeVisible({ timeout: 30_000 });

  await page.getByLabel("Site address").fill(origin);
  await page.getByRole("button", { name: "Add" }).click();
  await expect(page.getByRole("list", { name: "Allowed sites" })).toContainText(origin);
}

/** The snippet the Embed page shows, which a site pastes in. */
async function embedSnippet(page: Page, baseURL: string | undefined): Promise<string> {
  await page.goto("/embed");
  await expect(page.getByRole("heading", { name: "Embed", level: 1 })).toBeVisible();
  const snippet = (await page.locator("code", { hasText: "/api/public/embed.js" }).textContent())?.trim() ?? "";
  expect(snippet).toBe(`<script src="${baseURL}/api/public/embed.js" async></script>`);
  await expect(page.getByRole("button", { name: "Copy snippet" })).toBeVisible();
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
    await enablePublicResumeForOrigin(page, staticSite.origin);
    snippet = await embedSnippet(page, baseURL);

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
    await enablePublicResumeForOrigin(page, staticSite.origin);
    snippet = await embedSnippet(page, baseURL);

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

const rgb = (r: number, g: number, b: number) => `rgb(${r}, ${g}, ${b})`;

test("the sidebar's Embed page changes how the widget looks, previews it, and a static site shows the saved look with the Dossier Air footer (#21 review)", async ({
  page,
  browser,
  baseURL,
}) => {
  let snippet = "";
  const staticSite = await startStaticServer(
    () => `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Static Portfolio</title></head>
  <body style="margin:0;padding:24px;background:#f5f0e6;font-family:Georgia,serif">${snippet}</body>
</html>`,
  );
  const visitorContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    await enablePublicResumeForOrigin(page, staticSite.origin);

    // From the sidebar's Your profiles group, as an app-wide page.
    await page.goto("/");
    await page.getByRole("link", { name: "Embed", exact: true }).click();
    await expect(page).toHaveURL(/\/embed$/);
    await expect(page.getByRole("heading", { name: "Embed", level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: "Embed", exact: true })).toHaveAttribute("aria-current", "page");
    snippet = (await page.locator("code", { hasText: "/api/public/embed.js" }).textContent())?.trim() ?? "";
    expect(snippet).toBe(`<script src="${baseURL}/api/public/embed.js" async></script>`);
    await expect(page.getByRole("link", { name: "Allowed sites" })).toHaveAttribute("href", "/settings?section=public");
    await expect(page.getByRole("list", { name: "Allowed sites" })).toContainText(staticSite.origin);

    // Match my site, on a light and then a dark sample site.
    const preview = page.getByRole("region", { name: "Preview of the widget" });
    const widget = preview.locator(".da-widget");
    await expect(preview.getByText("Dossier Air™")).toBeVisible();
    await expect(widget).toHaveCSS("background-color", rgb(251, 248, 243));
    await page.getByRole("radio", { name: "Dark site" }).click();
    await expect(widget).toHaveCSS("background-color", rgb(15, 18, 24));

    // Custom: a dark look with an orange accent and a serif font. The preview follows before anything is saved.
    await page.getByRole("radio", { name: "Custom" }).click();
    await page.getByRole("button", { name: "Start from Dark" }).click();
    await page.getByLabel("Accent hex").fill("#c2410c");
    await page.getByLabel("Font").selectOption("serif");
    await page.getByRole("radio", { name: "Light site" }).click();
    await expect(widget).toHaveCSS("background-color", rgb(17, 19, 24));
    await expect(preview.locator(".da-btn-primary")).toHaveCSS("background-color", rgb(194, 65, 12));
    await expect(widget).toHaveCSS("font-family", /Georgia/);
    await expect(page.getByRole("button", { name: "Save appearance" })).toBeEnabled();

    await page.getByRole("button", { name: "Save appearance" }).click();
    await expect(page.getByText("Appearance saved.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save appearance" })).toBeDisabled();

    // A site that pastes the snippet gets the saved look, and the footer at the bottom right.
    const visitorPage = await visitorContext.newPage();
    await visitorPage.goto(staticSite.origin);
    const embedHost = visitorPage.locator(".dossier-air-embed");
    const siteWidget = embedHost.locator(".da-widget");
    await expect(siteWidget).toBeVisible();
    await expect(siteWidget).toHaveCSS("background-color", rgb(17, 19, 24));
    await expect(siteWidget).toHaveCSS("color", rgb(243, 244, 246));
    await expect(embedHost.locator(".da-btn-primary")).toHaveCSS("background-color", rgb(194, 65, 12));
    await expect(siteWidget).toHaveCSS("font-family", /Georgia/);

    const footer = embedHost.locator(".da-footer");
    await expect(footer).toHaveText("Dossier Air™");
    await expect(embedHost.locator(".da-footer svg")).toHaveAttribute("aria-hidden", "true");
    const [box, footerBox] = [await siteWidget.boundingBox(), await embedHost.locator(".da-brand").boundingBox()];
    expect(box && footerBox).toBeTruthy();
    // Right half and bottom edge of the widget.
    expect(footerBox!.x).toBeGreaterThan(box!.x + box!.width / 2);
    expect(footerBox!.x + footerBox!.width).toBeLessThanOrEqual(box!.x + box!.width);
    expect(footerBox!.y + footerBox!.height).toBeGreaterThan(box!.y + box!.height - 40);

    await visitorPage.close();
  } finally {
    await visitorContext.close();
    await staticSite.close();
  }
});

test("Match my site takes the static site's look, and the site's own --dossier-* variables win (#21 review)", async ({ page, browser, baseURL }) => {
  let snippet = "";
  let style = "";
  const staticSite = await startStaticServer(
    () => `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Static Portfolio</title></head>
  <body style="margin:0;padding:24px;background:#101820;color:#e8eef4;font-family:Georgia,serif">
    <a href="#top" style="color:#7dd3fc">Home</a>
    <div id="slot" style="${style}">${snippet}</div>
  </body>
</html>`,
  );
  const visitorContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    await enablePublicResumeForOrigin(page, staticSite.origin);
    snippet = await embedSnippet(page, baseURL);

    const visitorPage = await visitorContext.newPage();
    await visitorPage.goto(staticSite.origin);
    const siteWidget = visitorPage.locator(".dossier-air-embed .da-widget");
    await expect(siteWidget).toBeVisible();
    await expect(siteWidget).toHaveCSS("background-color", rgb(16, 24, 32));
    await expect(siteWidget).toHaveCSS("color", rgb(232, 238, 244));
    await expect(siteWidget).toHaveCSS("font-family", /Georgia/);
    // The page's link colour is the accent.
    await expect(visitorPage.locator(".dossier-air-embed .da-btn-primary")).toHaveCSS("background-color", rgb(125, 211, 252));
    await expect(visitorPage.locator(".dossier-air-embed .da-footer")).toHaveText("Dossier Air™");

    // The page's own variable beats what the widget read.
    style = "--dossier-accent:#ff00aa;--dossier-accent-text:#ffffff";
    await visitorPage.reload();
    await expect(visitorPage.locator(".dossier-air-embed .da-btn-primary")).toHaveCSS("background-color", rgb(255, 0, 170));
    await expect(visitorPage.locator(".dossier-air-embed .da-widget")).toHaveCSS("background-color", rgb(16, 24, 32));

    await visitorPage.close();
  } finally {
    await visitorContext.close();
    await staticSite.close();
  }
});
