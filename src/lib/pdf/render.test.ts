import { beforeEach, describe, expect, it, vi } from "vitest";

// A fake Chromium: each page waits until the test lets it print.
const fake = vi.hoisted(() => {
  type Handler = () => void;
  const state = {
    launches: 0,
    printing: 0,
    maxPrinting: 0,
    releases: [] as (() => void)[],
    routes: [] as string[],
    disconnect: undefined as Handler | undefined,
    redirected: false,
    launchOptions: undefined as unknown,
    visited: [] as string[],
    // What the preview does to the page, in order.
    steps: [] as string[],
    screenshotFails: false,
    sheet: { widthMm: 210, heightMm: 297, margin: "10mm 8mm" } as unknown,
  };
  const launch = async (options: unknown) => {
    state.launches += 1;
    state.launchOptions = options;
    return {
      on: (event: string, handler: Handler) => {
        if (event === "disconnected") state.disconnect = handler;
      },
      close: async () => {},
      newContext: async () => ({
        route: async (_pattern: string, handler: (route: unknown) => void) => {
          for (const url of ["http://localhost:3000/_next/static/app.css", "https://fonts.example/font.woff2"]) {
            handler({
              request: () => ({ url: () => url }),
              continue: () => state.routes.push(`continue ${url}`),
              abort: () => state.routes.push(`abort ${url}`),
            });
          }
        },
        newPage: async () => ({
          goto: async (url: string) => {
            state.visited.push(url);
            return { ok: () => true, status: () => 200, request: () => ({ redirectedFrom: () => (state.redirected ? {} : null) }) };
          },
          url: () => "http://localhost:3000/login?next=%2Fprint%2Fbase",
          evaluate: async () => state.sheet,
          emulateMedia: async (options: { media: string }) => void state.steps.push(`media ${options.media}`),
          setViewportSize: async (size: { width: number; height: number }) => void state.steps.push(`viewport ${size.width}x${size.height}`),
          addStyleTag: async (options: { content: string }) => void state.steps.push(`style ${options.content}`),
          screenshot: async (options: { type: string; clip: { x: number; y: number; width: number; height: number } }) => {
            if (state.screenshotFails) throw new Error("screenshot failed");
            state.steps.push(`screenshot ${options.type} ${options.clip.x},${options.clip.y} ${options.clip.width}x${options.clip.height}`);
            return new Uint8Array([137, 80, 78, 71]);
          },
          pdf: async () => {
            state.steps.push("pdf");
            state.printing += 1;
            state.maxPrinting = Math.max(state.maxPrinting, state.printing);
            await new Promise<void>((resolve) => state.releases.push(resolve));
            state.printing -= 1;
            return new Uint8Array([37, 80, 68, 70]);
          },
        }),
        close: async () => {},
      }),
    };
  };
  return { state, launch };
});

const fakeEnv = vi.hoisted(() => ({
  DOSSIER_SECRET: "a".repeat(32),
  DOSSIER_PUBLIC_URL: undefined as string | undefined,
  VERCEL: undefined as string | undefined,
  VERCEL_URL: undefined as string | undefined,
}));

vi.mock("playwright-core", () => ({ chromium: { launch: fake.launch } }));
vi.mock("@/lib/env", () => ({ env: fakeEnv }));
vi.mock("@sparticuz/chromium", () => ({ default: { args: ["--serverless-flag"], executablePath: async () => "/tmp/chromium" } }));

const { MAX_CONCURRENT_RENDERS, renderPdf, renderPdfWithPreview } = await import("./render");

/** Lets the pages that are printing finish, one tick at a time. */
async function settle() {
  for (let i = 0; i < 20; i++) {
    fake.state.releases.splice(0).forEach((release) => release());
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

beforeEach(() => {
  fake.state.routes = [];
  fake.state.maxPrinting = 0;
  fake.state.visited = [];
  fake.state.steps = [];
  fake.state.screenshotFails = false;
  fake.state.sheet = { widthMm: 210, heightMm: 297, margin: "10mm 8mm" };
  fakeEnv.DOSSIER_PUBLIC_URL = undefined;
  fakeEnv.VERCEL = undefined;
  fakeEnv.VERCEL_URL = undefined;
});

describe("renderPdf", () => {
  it("prints a page to PDF, letting Chromium reach only the app", async () => {
    const rendering = renderPdf("/print/base");
    await settle();
    expect(await rendering).toEqual(new Uint8Array([37, 80, 68, 70]));
    expect(fake.state.routes).toEqual([
      "continue http://localhost:3000/_next/static/app.css",
      "abort https://fonts.example/font.woff2",
    ]);
  });

  it("refuses to print a page that redirected, rather than print the sign-in page as the document (#328)", async () => {
    fake.state.redirected = true;
    try {
      await expect(renderPdf("/print/base?fit=1")).rejects.toThrow("The print page /print/base?fit=1 redirected to /login.");
    } finally {
      fake.state.redirected = false;
    }
  });

  it("reuses one browser and prints at most two pages at once, queueing the rest", async () => {
    const launches = fake.state.launches;
    const renders = Array.from({ length: 5 }, () => renderPdf("/print/base"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fake.state.printing).toBe(MAX_CONCURRENT_RENDERS);
    await settle();
    await Promise.all(renders);
    expect(fake.state.maxPrinting).toBe(MAX_CONCURRENT_RENDERS);
    expect(fake.state.launches).toBe(launches);
  });

  it("starts a new browser after the old one crashed", async () => {
    const launches = fake.state.launches;
    fake.state.disconnect?.();
    const rendering = renderPdf("/print/base");
    await settle();
    await rendering;
    expect(fake.state.launches).toBe(launches + 1);
  });

  it("launches the installed Chromium off Vercel, as before", async () => {
    const rendering = renderPdf("/print/base");
    await settle();
    await rendering;
    expect(fake.state.launchOptions).toEqual({ args: ["--disable-dev-shm-usage"] });
  });

  it("on Vercel, launches the serverless Chromium and prints from the deployment's own URL", async () => {
    fakeEnv.VERCEL = "1";
    fakeEnv.VERCEL_URL = "dossier-air-abc.vercel.app";
    fake.state.disconnect?.();
    const rendering = renderPdf("/print/resume/app1");
    await settle();
    expect(await rendering).toEqual(new Uint8Array([37, 80, 68, 70]));
    expect(fake.state.launchOptions).toEqual({ executablePath: "/tmp/chromium", args: ["--serverless-flag"], headless: true });
    expect(fake.state.visited).toEqual(["https://dossier-air-abc.vercel.app/print/resume/app1"]);
  });

  it("on Vercel, prints from DOSSIER_PUBLIC_URL when it's set", async () => {
    fakeEnv.VERCEL = "1";
    fakeEnv.VERCEL_URL = "dossier-air-abc.vercel.app";
    fakeEnv.DOSSIER_PUBLIC_URL = "https://dossier.example.com";
    const rendering = renderPdf("/print/base");
    await settle();
    await rendering;
    expect(fake.state.visited).toEqual(["https://dossier.example.com/print/base"]);
  });

  it("on Vercel with no public address, refuses to print rather than open https://undefined", async () => {
    fakeEnv.VERCEL = "1";
    await expect(renderPdf("/print/base")).rejects.toThrow("DOSSIER_PUBLIC_URL");
    expect(fake.state.visited).toEqual([]);
  });
});

describe("renderPdfWithPreview (#21)", () => {
  it("prints the PDF, then takes a PNG of the first sheet from the same page, at the paper's size with the page margins", async () => {
    const rendering = renderPdfWithPreview("/print/public");
    await settle();
    const { pdf, preview } = await rendering;
    expect(pdf).toEqual(new Uint8Array([37, 80, 68, 70]));
    expect(preview).toEqual(new Uint8Array([137, 80, 78, 71]));
    // One page load, so one Chromium session for both; A4 is 794 x 1123 CSS pixels.
    expect(fake.state.visited).toEqual(["http://localhost:3000/print/public"]);
    expect(fake.state.steps).toEqual([
      "pdf",
      "media print",
      "viewport 794x1123",
      expect.stringMatching(/^style .*margin: 10mm 8mm/),
      "screenshot png 0,0 794x1123",
    ]);
  });

  it("sizes the sheet for US Letter too", async () => {
    fake.state.sheet = { widthMm: 215.9, heightMm: 279.4, margin: "0px" };
    const rendering = renderPdfWithPreview("/print/public");
    await settle();
    await rendering;
    expect(fake.state.steps).toContain("viewport 816x1056");
  });

  it("falls back to A4 without margins when the page's paper size can't be read", async () => {
    fake.state.sheet = null;
    const rendering = renderPdfWithPreview("/print/public");
    await settle();
    expect((await rendering).preview).toEqual(new Uint8Array([137, 80, 78, 71]));
    expect(fake.state.steps).toContain("viewport 794x1123");
  });

  it("still hands back the PDF, with no preview, when the screenshot fails: the thumbnail never costs the resume", async () => {
    fake.state.screenshotFails = true;
    const rendering = renderPdfWithPreview("/print/public");
    await settle();
    expect(await rendering).toEqual({ pdf: new Uint8Array([37, 80, 68, 70]), preview: null });
  });

  it("takes a slot like any render: with renderPdf, at most two pages at once", async () => {
    const renders = [renderPdfWithPreview("/print/public"), renderPdf("/print/base"), renderPdfWithPreview("/print/public"), renderPdf("/print/base")];
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fake.state.printing).toBe(MAX_CONCURRENT_RENDERS);
    await settle();
    await Promise.all(renders);
    expect(fake.state.maxPrinting).toBe(MAX_CONCURRENT_RENDERS);
  });

  it("refuses a redirected page, like renderPdf, rather than take a picture of the sign-in page", async () => {
    fake.state.redirected = true;
    try {
      await expect(renderPdfWithPreview("/print/public")).rejects.toThrow("redirected to /login");
      expect(fake.state.steps).not.toContain("media print");
    } finally {
      fake.state.redirected = false;
    }
  });
});
