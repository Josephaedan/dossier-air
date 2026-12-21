import "server-only";

import { chromium, type Browser, type Page } from "playwright-core";

import { env } from "@/lib/env";
import { logServerError } from "@/lib/log";

import { browserLaunchOptions, onVercel } from "./browser-launch";
import { PRINT_TOKEN_HEADER, signPrintToken } from "./print-token";

// PDFs are printed by headless Chromium from the app's own print pages, so
// they match the preview (RES-5, RES-7). One browser is shared by every
// render and relaunched if it crashes; a few pages print at once and the
// rest wait their turn. After a while without renders the browser closes to
// give its memory back, and the next render starts it again.

/**
 * Pages printed at the same time; the rest queue. Measured with 2 vCPUs and
 * 1 GB (E11-6): a render takes about 0.25 s, so more at once only shares the
 * CPU; six requested together finish in 1.4 s at a peak of 520 MB.
 */
export const MAX_CONCURRENT_RENDERS = 2;
/** Close the browser after this long without a render. */
const IDLE_MS = 5 * 60_000;
const NAVIGATION_TIMEOUT_MS = 20_000;

type Pool = {
  browser: Promise<Browser> | null;
  active: number;
  queue: (() => void)[];
  idleTimer: ReturnType<typeof setTimeout> | null;
};

// Kept on globalThis so the dev server's hot reloads don't leak browsers.
const globalForPdf = globalThis as unknown as { pdfPool?: Pool };
const pool: Pool = (globalForPdf.pdfPool ??= { browser: null, active: 0, queue: [], idleTimer: null });

/**
 * Where the app itself is listening, for Chromium to open print pages. On
 * Vercel the functions can't reach localhost, so it's the deployment's public
 * address; elsewhere the app is on this machine.
 *
 * Deployment Protection blocks VERCEL_URL, so a print page answers with the
 * sign-in page there: DOSSIER_PUBLIC_URL is recommended on Vercel.
 */
function appOrigin(): string {
  if (!onVercel()) return `http://localhost:${process.env.PORT ?? 3000}`;
  if (env.DOSSIER_PUBLIC_URL) return env.DOSSIER_PUBLIC_URL;
  if (env.VERCEL_URL) return `https://${env.VERCEL_URL}`;
  throw new Error("PDFs can't be rendered: set DOSSIER_PUBLIC_URL to the address Dossier Air is reached at.");
}

function browser(): Promise<Browser> {
  if (!pool.browser) {
    const launching = browserLaunchOptions()
      .then((options) => chromium.launch(options))
      .then((launched) => {
        // A crashed or closed browser is replaced on the next render.
        launched.on("disconnected", () => {
          if (pool.browser === launching) pool.browser = null;
        });
        return launched;
      });
    launching.catch(() => {
      if (pool.browser === launching) pool.browser = null;
    });
    pool.browser = launching;
  }
  return pool.browser;
}

async function acquire(): Promise<void> {
  if (pool.idleTimer) clearTimeout(pool.idleTimer);
  pool.idleTimer = null;
  if (pool.active < MAX_CONCURRENT_RENDERS) {
    pool.active += 1;
    return;
  }
  // The slot is handed over by release(), so `active` stays the same.
  await new Promise<void>((resolve) => pool.queue.push(resolve));
}

function release(): void {
  const next = pool.queue.shift();
  if (next) return next();
  pool.active -= 1;
  if (pool.active === 0) {
    pool.idleTimer = setTimeout(() => {
      const closing = pool.browser;
      pool.browser = null;
      void closing?.then((open) => open.close()).catch(() => {});
    }, IDLE_MS);
    pool.idleTimer.unref?.();
  }
}

/** CSS pixels per millimetre, as Chromium lays out a screen. */
const PX_PER_MM = 96 / 25.4;
/** What a preview is taken at when the page's paper can't be read: A4 without margins. */
const FALLBACK_SHEET = { widthMm: 210, heightMm: 297, margin: "0" };

/** Runs `work` on a print page, in this render's slot and a context of its own that can reach only the app. */
async function onPrintPage<T>(path: string, work: (page: Page) => Promise<T>): Promise<T> {
  await acquire();
  try {
    const origin = appOrigin();
    const context = await (await browser()).newContext({
      extraHTTPHeaders: { [PRINT_TOKEN_HEADER]: await signPrintToken(path) },
    });
    try {
      await context.route("**/*", (route) =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort("blockedbyclient"),
      );
      const page = await context.newPage();
      const response = await page.goto(`${origin}${path}`, { waitUntil: "load", timeout: NAVIGATION_TIMEOUT_MS });
      if (!response?.ok()) throw new Error(`The print page ${path} answered ${response?.status() ?? "nothing"}.`);
      // A print page only redirects when it refuses the token, to the sign-in
      // page, which answers 200. Printing that would hand it over as the document.
      if (response.request().redirectedFrom()) throw new Error(`The print page ${path} redirected to ${new URL(page.url()).pathname}.`);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      return await work(page);
    } finally {
      await context.close();
    }
  } finally {
    release();
  }
}

const printToPdf = (page: Page) => page.pdf({ preferCSSPageSize: true, printBackground: true });

/**
 * Prints an app page (e.g. "/print/base") to a PDF at the page size its
 * print CSS sets. Chromium may only talk to the app: anything else is
 * blocked, so fonts come from the bundle and nothing leaves the server.
 */
export async function renderPdf(path: string): Promise<Uint8Array> {
  return onPrintPage(path, printToPdf);
}

/**
 * A PNG of the page's first sheet, as it prints: laid out at the paper's size
 * from the page's own `@page` rule (size and margins, which a screenshot
 * doesn't apply by itself), in print styles. About 800 px wide, which is
 * plenty for a thumbnail.
 */
async function firstSheetPng(page: Page): Promise<Uint8Array> {
  const read = await page.evaluate(() => {
    for (const sheet of Array.from(document.styleSheets)) {
      for (const rule of Array.from(sheet.cssRules)) {
        if (!(rule instanceof CSSPageRule)) continue;
        const size = /size:\s*([\d.]+)mm\s+([\d.]+)mm/.exec(rule.cssText);
        const margin = /margin:\s*([^;]+);/.exec(rule.cssText);
        if (size) return { widthMm: Number(size[1]), heightMm: Number(size[2]), margin: margin?.[1] ?? "0" };
      }
    }
    return null;
  });
  const { widthMm, heightMm, margin } = read ?? FALLBACK_SHEET;
  const width = Math.round(widthMm * PX_PER_MM);
  const height = Math.round(heightMm * PX_PER_MM);
  await page.emulateMedia({ media: "print" });
  await page.setViewportSize({ width, height });
  // The page margins are the body's, as there are no pages on a screen.
  await page.addStyleTag({ content: `html { margin: 0 !important; } body { margin: ${margin} !important; }` });
  return page.screenshot({ type: "png", clip: { x: 0, y: 0, width, height } });
}

/**
 * `renderPdf()`, and a PNG of the first page from the same Chromium page, for
 * a document shown as a thumbnail (the Latest resume, #21). Failing to take
 * the picture never costs the PDF: it's null then.
 */
export async function renderPdfWithPreview(path: string): Promise<{ pdf: Uint8Array; preview: Uint8Array | null }> {
  return onPrintPage(path, async (page) => {
    const pdf = await printToPdf(page);
    const preview = await firstSheetPng(page).catch((error: unknown) => {
      logServerError("renderPdfWithPreview", error);
      return null;
    });
    return { pdf, preview };
  });
}
