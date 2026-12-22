import { globSync, readFileSync } from "node:fs";

import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { describe, expect, it } from "vitest";

import nextConfig from "../../../next.config";

describe("next.config's file tracing for serverless Chromium", () => {
  it("ships the Chromium build only with the functions that print PDFs", () => {
    const includes = nextConfig.outputFileTracingIncludes ?? {};
    const shippedWith = Object.keys(includes).filter((route) => includes[route].some((file) => file.includes("@sparticuz/chromium")));
    expect(shippedWith.sort()).toEqual(["/api/content-source/sync", "/api/internal/render-latest-resume", "/api/pdf", "/api/public/tailor", "/applications/**", "/settings"]);
  });

  it("leaves it out of the Latest resume and its thumbnail, whose 503 hands the render to the render route (#62)", () => {
    // queueLatestResume({ visitor: true }) hands the job off on Vercel, so nothing renders in these functions.
    // Next matches keys as substrings, so check every public address and the render route against them all.
    const includes = nextConfig.outputFileTracingIncludes ?? {};
    const reaches = (route: string) => Object.keys(includes).some((key) => route.includes(key) && includes[key].some((file) => file.includes("@sparticuz/chromium")));
    expect(reaches("/api/public/resume")).toBe(false);
    expect(reaches("/api/public/resume/preview")).toBe(false);
    expect(reaches("/api/public/profile")).toBe(false);
    expect(reaches("/api/internal/render-latest-resume")).toBe(true);
  });

  it("leaves it out of the held-PDF downloads, which only read the Blob store", () => {
    // Next matches route keys as substrings, so "/api/pdf" reaches "/api/pdf/[id]" too; the brackets are escaped for the glob.
    const excludes = nextConfig.outputFileTracingExcludes ?? {};
    expect(excludes["/api/pdf/\\[id\\]"]).toEqual(["./node_modules/@sparticuz/chromium/bin/**"]);
    expect(excludes["/api/public/tailor/\\[id\\]"]).toEqual(["./node_modules/@sparticuz/chromium/bin/**"]);
  });

  it("ships the build's brotli-packed binaries, which Chromium unpacks at run time", () => {
    const includes = nextConfig.outputFileTracingIncludes ?? {};
    expect(includes["/api/pdf"]).toEqual(["./node_modules/@sparticuz/chromium/bin/**"]);
  });
});

// Framing (#21): every response says no one may frame it (X-Frame-Options),
// except the two PDF addresses, which the Owner's Allowed sites may show in an
// iframe. Those send their own frame-ancestors (publicApi's `frameable`).
describe("next.config's framing headers", () => {
  const rules = async () => (await nextConfig.headers?.()) ?? [];
  /** What Next.js would send with a response at `path`, from the rules that don't depend on the request's headers. */
  async function headersFor(path: string): Promise<Record<string, string>> {
    const sent: Record<string, string> = {};
    for (const rule of await rules()) {
      if (rule.has || rule.missing || !getPathMatch(rule.source, { removeUnnamedParams: true, strict: true })(path)) continue;
      for (const { key, value } of rule.headers) sent[key] = value;
    }
    return sent;
  }

  const PDF_ADDRESSES = ["/api/public/resume", "/api/public/tailor/0b6f1d2e-4a3c-4b8e-9f10-2c3d4e5f6a7b"];

  it("denies framing on pages and every other address", async () => {
    for (const path of ["/", "/login", "/embed", "/settings", "/api/pdf/1", "/api/public/embed.js", "/api/public/profile", "/api/public/tailor", "/api/public/resume/preview", "/api/public/tailor/a/b", "/api/public/resume/", "/api/public/resumes", "/print/public"]) {
      expect((await headersFor(path))["X-Frame-Options"], path).toBe("DENY");
    }
  });

  it("leaves the PDF addresses without X-Frame-Options, as publicApi gives them a frame-ancestors of their own", async () => {
    for (const path of PDF_ADDRESSES) expect(await headersFor(path), path).not.toHaveProperty("X-Frame-Options");
  });

  it("still sends the other security headers with the PDFs", async () => {
    for (const path of PDF_ADDRESSES) {
      expect(await headersFor(path), path).toMatchObject({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin" });
      expect((await headersFor(path))["Permissions-Policy"], path).toContain("camera=()");
    }
  });

  it("is left off exactly the routes that are frameable, and no others", () => {
    const frameable = globSync("src/app/api/**/route.ts").filter((file) => /frameable:\s*true/.test(readFileSync(file, "utf8"))).map((file) => file.replaceAll("\\", "/"));
    expect(frameable.sort()).toEqual(["src/app/api/public/resume/route.ts", "src/app/api/public/tailor/[id]/route.ts"]);
  });
});
