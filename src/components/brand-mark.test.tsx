import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BrandMark } from "./brand-mark";

const iconSvg = readFileSync(join(process.cwd(), "src/app/icon.svg"), "utf8");

/** The start of Dossier's "D", which Dossier Air's mark keeps (#41). */
const DOSSIER_D_START = "M1179.8 691.9Q1179.8 974";

function iconPaths() {
  const doc = new DOMParser().parseFromString(iconSvg, "image/svg+xml");
  return [...doc.querySelectorAll("path")].map((p) => p.getAttribute("d"));
}

describe("BrandMark", () => {
  it("draws the same mark as src/app/icon.svg", () => {
    const { container } = render(<BrandMark />);
    const drawn = [...container.querySelectorAll("path")].map((p) => p.getAttribute("d"));
    expect(drawn).toEqual(iconPaths());
  });

  it("is Dossier's D with a cloud over its bottom right (#41)", () => {
    const [d, cloud, ...rest] = iconPaths();
    expect(d?.startsWith(DOSSIER_D_START)).toBe(true);
    expect(cloud).toMatch(/A/);
    expect(rest).toEqual([]);
  });
});
