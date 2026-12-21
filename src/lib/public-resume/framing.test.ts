import { describe, expect, it } from "vitest";

import { frameAncestorsPolicy } from "./framing";

// Who may show a PDF address in a frame (#21): the deployment's own pages
// (the Embed page's preview) and the Owner's Allowed sites, nobody else.
describe("frameAncestorsPolicy", () => {
  it("lets only the deployment's own pages frame it when there are no Allowed sites", () => {
    expect(frameAncestorsPolicy([])).toBe("frame-ancestors 'self'");
  });

  it("names exactly the Allowed sites, after 'self'", () => {
    expect(frameAncestorsPolicy(["https://me.example", "http://localhost:4000"])).toBe("frame-ancestors 'self' https://me.example http://localhost:4000");
  });

  it("writes a site once, and keeps an IPv6 address's brackets", () => {
    expect(frameAncestorsPolicy(["https://me.example", "https://me.example", "http://[::1]:8080"])).toBe("frame-ancestors 'self' https://me.example http://[::1]:8080");
  });

  it("drops anything that isn't a plain origin, so a stored value can't add directives, sources or headers", () => {
    const strange = [
      "https://me.example; script-src *",
      "https://me.example, https://evil.example",
      "https://me.example https://evil.example",
      "https://me.example/path",
      "https://me.example\r\nSet-Cookie: a=b",
      "https://*.example",
      "https://me.example'",
      "https://ме.example",
      "*",
      "'none'",
      "data:",
      "javascript:alert(1)",
      "ftp://me.example",
      "",
    ];
    expect(frameAncestorsPolicy(strange)).toBe("frame-ancestors 'self'");
    expect(frameAncestorsPolicy([...strange, "https://ok.example"])).toBe("frame-ancestors 'self' https://ok.example");
  });
});
