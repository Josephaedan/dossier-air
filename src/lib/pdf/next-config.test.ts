import { describe, expect, it } from "vitest";

import nextConfig from "../../../next.config";

describe("next.config's file tracing for serverless Chromium", () => {
  it("ships the Chromium build only with the functions that print PDFs", () => {
    const includes = nextConfig.outputFileTracingIncludes ?? {};
    const shippedWith = Object.keys(includes).filter((route) => includes[route].some((file) => file.includes("@sparticuz/chromium")));
    expect(shippedWith.sort()).toEqual(["/api/content-source/sync", "/api/pdf", "/api/public/tailor", "/applications/**", "/settings"]);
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
