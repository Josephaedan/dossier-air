import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { devices, type Page } from "@playwright/test";

import { expect, test } from "./record";
import { resetData } from "./support";

const VISITOR_NOTICE =
  "Your job posting is read by AI and shared with the resume owner, who may keep it, so leave out anything private. Your IP address isn't stored with it; a scrambled code made from it limits how often you can ask.";

// Embed script (#21, ADR-0009): split into focused tests so each stays
// comfortably under the recording timeout.
// 1. Embed page snippet + static site mount + Latest resume PDF + real
//    cross-origin tailoring SSE -> Match notes -> PDF download.
// 2. Mocked 429 rate-limit and 503 paused budget UI states.
// 3. Sidebar -> Embed -> change the appearance -> the preview follows -> save ->
//    a static site shows the saved look, with the Dossier Air footer bottom right.
// 4. "Match my site" takes a static site's look, and its own --dossier-* variables win.
// 5. The Latest resume's thumbnail, and its fallback to the button alone.
// 6. Preview: the PDF in a frame on a desktop browser (an Allowed site may frame it, no other page can),
//    in the Embed page's own preview, and the phone fallback, which opens the PDF in a new tab.
//
// Playwright's default headless Chromium (the headless shell, which CI installs) has no PDF viewer, so
// the widget wouldn't offer Preview in it: the preview specs make the page say it has one, and check
// that the frame isn't refused. With E2E_PDF_VIEWER=1 they run in the full Chromium instead
// (`playwright install chromium`), whose real PDF viewer shows the page, as in the recording.

test.use({ channel: process.env.E2E_PDF_VIEWER ? "chromium" : undefined });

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
  await page.getByRole("button", { name: "Add", exact: true }).click();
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

    const latestLink = embedHost.getByRole("link", { name: /View latest resume/i });
    await expect(latestLink).toBeVisible();
    const latestHref = await latestLink.getAttribute("href");
    expect(latestHref).toBe(`${baseURL}/api/public/resume`);

    // The first page, as a thumbnail that opens the PDF in a new tab.
    const thumbnail = embedHost.getByRole("img", { name: "First page of the latest resume" });
    await expect(thumbnail).toBeVisible();
    expect(await thumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(700);
    await expect(embedHost.locator("a.da-thumb")).toHaveAttribute("href", latestHref!);
    await expect(embedHost.locator("a.da-thumb")).toHaveAttribute("target", "_blank");
    // The static site isn't signed in; the picture is public like the PDF.
    const png = await visitorContext.request.get(`${baseURL}/api/public/resume/preview`, { headers: { origin: staticSite.origin } });
    expect(png.status()).toBe(200);
    expect(png.headers()["content-type"]).toBe("image/png");
    expect(png.headers()["cache-control"]).toBe("public, max-age=60");
    const bytes = await png.body();
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    // A4 or Letter at 96 dpi: about 800 px wide, and as tall as the paper.
    expect(bytes.readUInt32BE(16)).toBeGreaterThan(780);
    expect(bytes.readUInt32BE(16)).toBeLessThan(830);
    expect(bytes.readUInt32BE(20)).toBeGreaterThan(1000);

    const latestResponse = await visitorContext.request.get(latestHref!, { headers: { origin: staticSite.origin } });
    expect(latestResponse.status()).toBe(200);
    expect(latestResponse.headers()["content-type"]).toBe("application/pdf");

    await expect(embedHost.getByText(VISITOR_NOTICE)).toBeVisible();

    await embedHost.getByLabel("Tailor for a role").fill("Senior TypeScript Engineer at Ledgerly\n- TypeScript\n- PostgreSQL");
    await embedHost.getByRole("button", { name: "Tailor resume" }).click();

    await expect(embedHost.getByRole("heading", { name: "Match notes" })).toBeVisible({ timeout: 45_000 });
    const tailoredLink = embedHost.getByRole("link", { name: /View tailored resume/i });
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
    await expect(embedHost.locator("[data-da-status]").getByRole("link", { name: /View latest resume/i })).toHaveAttribute(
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
    await expect(embedHost.locator("[data-da-status]").getByRole("link", { name: /View latest resume/i })).toHaveAttribute(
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

test("falls back to the button alone when the thumbnail can't be loaded (#21)", async ({ page, browser, baseURL }) => {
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
    // Still being prepared, as a Visitor finds it just after the Owner's edit removed the old one.
    await visitorPage.route("**/api/public/resume/preview", (route) =>
      route.fulfill({ status: 503, headers: { "retry-after": "10", "content-type": "application/json" }, body: JSON.stringify({ error: "The resume is being prepared." }) }),
    );
    await visitorPage.goto(staticSite.origin);
    const embedHost = visitorPage.locator(".dossier-air-embed");
    await expect(embedHost.getByRole("link", { name: /View latest resume/i })).toHaveAttribute("href", `${baseURL}/api/public/resume`);
    await expect(embedHost.locator(".da-latest")).toHaveCount(0);
    await expect(embedHost.getByRole("img")).toHaveCount(0);

    await visitorPage.close();
  } finally {
    await visitorContext.close();
    await staticSite.close();
  }
});

/**
 * The addresses of the frames Chromium refused to show, by X-Frame-Options or frame-ancestors (it
 * fails their request with ERR_BLOCKED_BY_RESPONSE), as they happen.
 */
function watchRefusedFrames(page: Page): string[] {
  const refused: string[] = [];
  page.on("requestfailed", (request) => {
    if (request.failure()?.errorText === "net::ERR_BLOCKED_BY_RESPONSE") refused.push(request.url());
  });
  return refused;
}

/** Headless Chromium's shell has no PDF viewer and says so; the widget only offers Preview where there is one. */
const claimPdfViewer = () => {
  const native = navigator.pdfViewerEnabled;
  (window as unknown as { nativePdfViewer: boolean }).nativePdfViewer = native;
  if (native === false) Object.defineProperty(navigator, "pdfViewerEnabled", { value: true });
};

test("a desktop browser previews the Latest resume in a frame on an Allowed site, and no other page or site can frame it (#21)", async ({ page, browser, baseURL }) => {
  let snippet = "";
  const html = () => `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Static Portfolio</title></head>
  <body style="margin:0;padding:24px">${snippet}</body>
</html>`;
  const allowedSite = await startStaticServer(html);
  // The same server by another name: another origin, which the Owner hasn't allowed.
  const strangerOrigin = allowedSite.origin.replace("127.0.0.1", "localhost");
  const visitorContext = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 1000 } });
  try {
    await enablePublicResumeForOrigin(page, allowedSite.origin);
    snippet = await embedSnippet(page, baseURL);

    const visitorPage = await visitorContext.newPage();
    await visitorPage.addInitScript(claimPdfViewer);
    const refused = watchRefusedFrames(visitorPage);
    await visitorPage.goto(allowedSite.origin);
    const embedHost = visitorPage.locator(".dossier-air-embed");
    const toggle = embedHost.getByRole("button", { name: "Preview" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    // Closed, nothing is loaded.
    await expect(embedHost.locator("iframe")).toHaveCount(0);

    const framed = visitorPage.waitForResponse((response) => response.url().startsWith(`${baseURL}/api/public/resume`) && response.request().frame() !== visitorPage.mainFrame());
    await toggle.click();
    const response = await framed;
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe("application/pdf");
    // Only this site (and Dossier Air's own pages) may frame it.
    expect(response.headers()["content-security-policy"]).toBe(`frame-ancestors 'self' ${allowedSite.origin}`);
    expect(response.headers()["x-frame-options"]).toBeUndefined();
    await expect(embedHost.getByRole("button", { name: "Hide preview" })).toHaveAttribute("aria-expanded", "true");
    await expect(embedHost.locator("iframe")).toHaveAttribute("title", "Latest resume (PDF preview)");
    await expect(embedHost.locator("iframe")).toBeVisible();
    if (await visitorPage.evaluate(() => (window as unknown as { nativePdfViewer: boolean }).nativePdfViewer)) {
      // With a real PDF viewer, the frame commits to the PDF; if it were refused it would be an error page.
      await expect.poll(() => visitorPage.frames().map((frame) => frame.url()).some((url) => url.startsWith(`${baseURL}/api/public/resume`))).toBe(true);
    }
    await visitorPage.waitForTimeout(500);
    expect(refused).toEqual([]);

    // Everything else is still refused: a page of Dossier Air, and the PDF's neighbours.
    for (const path of ["/login", "/api/public/resume/preview", "/api/public/embed.js"]) {
      await visitorPage.evaluate((src) => {
        const frame = document.createElement("iframe");
        frame.src = src;
        document.body.append(frame);
      }, `${baseURL}${path}`);
      await expect.poll(() => refused, { message: path }).toContain(`${baseURL}${path}`);
    }

    // The same widget on a site the Owner hasn't allowed gets its frame refused.
    const stranger = await visitorContext.newPage();
    await stranger.addInitScript(claimPdfViewer);
    const strangerRefused = watchRefusedFrames(stranger);
    await stranger.goto(strangerOrigin);
    const strangerFrame = stranger.waitForResponse((response) => response.url().startsWith(`${baseURL}/api/public/resume`) && response.request().frame() !== stranger.mainFrame());
    await stranger.locator(".dossier-air-embed").getByRole("button", { name: "Preview" }).click();
    expect((await strangerFrame).headers()["content-security-policy"]).toBe(`frame-ancestors 'self' ${allowedSite.origin}`);
    // The headless shell turns a PDF into a download without checking who frames it; a real PDF viewer refuses.
    if (await stranger.evaluate(() => (window as unknown as { nativePdfViewer: boolean }).nativePdfViewer)) {
      await expect.poll(() => strangerRefused).toContain(`${baseURL}/api/public/resume`);
    }

    await stranger.close();
    await visitorPage.close();
  } finally {
    await visitorContext.close();
    await allowedSite.close();
  }
});

test("on a phone the thumbnail opens the PDF in a new tab, and there's no frame to offer (#21)", async ({ page, browser, baseURL }) => {
  let snippet = "";
  const staticSite = await startStaticServer(
    () => `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>Static Portfolio</title></head>
  <body style="margin:0;padding:16px">${snippet}</body>
</html>`,
  );
  const phone = await browser.newContext({ ...devices["Pixel 7"], storageState: { cookies: [], origins: [] } });
  try {
    await enablePublicResumeForOrigin(page, staticSite.origin);
    snippet = await embedSnippet(page, baseURL);

    const phonePage = await phone.newPage();
    // Even a phone that says it has a viewer: a touch screen can't show a PDF in a frame.
    await phonePage.addInitScript(claimPdfViewer);
    await phonePage.goto(staticSite.origin);
    const embedHost = phonePage.locator(".dossier-air-embed");
    await expect(embedHost.getByRole("img", { name: "First page of the latest resume" })).toBeVisible();
    await expect(embedHost.locator("a.da-thumb")).toHaveAttribute("href", `${baseURL}/api/public/resume`);
    await expect(embedHost.locator("a.da-thumb")).toHaveAttribute("target", "_blank");
    await expect(embedHost.getByRole("link", { name: /View latest resume/i })).toBeVisible();
    await expect(embedHost.getByRole("button", { name: /preview/i })).toHaveCount(0);
    await expect(embedHost.locator("iframe")).toHaveCount(0);
    // The longer notice wraps inside the embed at phone width rather than running past it.
    const notice = await embedHost.getByText(VISITOR_NOTICE).boundingBox();
    const host = await embedHost.boundingBox();
    expect(notice!.x + notice!.width).toBeLessThanOrEqual(host!.x + host!.width);

    await phonePage.close();
  } finally {
    await phone.close();
    await staticSite.close();
  }
});

test("the Embed page's preview shows the Owner's own Latest resume as a thumbnail and in a frame, within the page's own policy (#21)", async ({ page, baseURL }) => {
  await enablePublicResumeForOrigin(page, "http://127.0.0.1:9");
  await page.addInitScript(claimPdfViewer);
  const refused = watchRefusedFrames(page);
  const violations: string[] = [];
  page.on("console", (message) => /Content Security Policy/.test(message.text()) && violations.push(message.text()));
  await page.goto("/embed");
  const preview = page.getByRole("region", { name: "Preview of the widget" });
  await expect(preview.getByRole("img", { name: "First page of the latest resume" })).toBeVisible();

  const framed = page.waitForResponse((response) => response.url() === `${baseURL}/api/public/resume` && response.request().frame() !== page.mainFrame());
  await preview.getByRole("button", { name: "Preview" }).click();
  const response = await framed;
  expect(response.status()).toBe(200);
  // This page is the deployment itself, so 'self' is what lets it in.
  expect(response.headers()["content-security-policy"]).toBe("frame-ancestors 'self' http://127.0.0.1:9");
  await expect(preview.locator("iframe")).toHaveAttribute("title", "Latest resume (PDF preview)");
  await expect(preview.locator("iframe")).toBeVisible();
  await page.waitForTimeout(500);
  expect(refused).toEqual([]);
  expect(violations).toEqual([]);

  await preview.getByRole("button", { name: "Hide preview" }).click();
  await expect(preview.locator("iframe")).toHaveCount(0);
});

