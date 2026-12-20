import { describe, expect, it } from "vitest";

import { PRODUCT_NAME, rootTitle } from "./product-name";

describe("product name", () => {
  it("is Dossier Air, with the page title template using it", () => {
    expect(PRODUCT_NAME).toBe("Dossier Air");
    expect(rootTitle).toEqual({ default: "Dossier Air", template: "%s · Dossier Air" });
  });
});
