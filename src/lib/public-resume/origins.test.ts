import { describe, expect, it } from "vitest";

import { normalizeOrigin } from "./origins";

describe("allowed sites", () => {
  it("keeps a site's scheme, host and port, and drops the rest of the address", () => {
    expect(normalizeOrigin("https://Me.Example/about/?x=1#top")).toBe("https://me.example");
    expect(normalizeOrigin("  http://localhost:4321/ ")).toBe("http://localhost:4321");
    expect(normalizeOrigin("https://me.example:443")).toBe("https://me.example");
  });

  it("refuses anything that isn't a web site's address", () => {
    for (const bad of ["", "me.example", "ftp://me.example", "javascript:alert(1)", "null", "https://", "*", "https://*.example"]) {
      expect(normalizeOrigin(bad), bad).toBeNull();
    }
  });
});
