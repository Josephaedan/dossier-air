import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { REPOSITORY_URL } from "@/lib/repository";

// The issue forms (.github/ISSUE_TEMPLATE) send people to this repository, not
// the original Dossier's (#91): above all a private security report.

const root = join(import.meta.dirname, "..");
const folder = join(root, ".github/ISSUE_TEMPLATE");
const forms = readdirSync(folder).map((name) => ({ name, text: readFileSync(join(folder, name), "utf8") }));
const links = forms.flatMap(({ name, text }) => (text.match(/https:\/\/github\.com\/[^\s)"]+/g) ?? []).map((url) => ({ name, url })));

describe("issue forms", () => {
  it("links only to this repository", () => {
    expect(links.length).toBeGreaterThan(0);
    expect(links.filter(({ url }) => !url.startsWith(`${REPOSITORY_URL}/`))).toEqual([]);
  });

  it("links only to files and headings that exist", () => {
    const missing = links.filter(({ url }) => {
      const [path, heading] = url.split("/blob/main/")[1]?.split("#") ?? [];
      if (!path) return false;
      if (!existsSync(join(root, path))) return true;
      const headings = readFileSync(join(root, path), "utf8")
        .split(/\r?\n/)
        .filter((line) => /^#+ /.test(line))
        .map((line) => line.replace(/^#+ /, "").toLowerCase().replace(/[^\w\- ]/g, "").replaceAll(" ", "-"));
      return heading !== undefined && !headings.includes(heading);
    });
    expect(missing).toEqual([]);
  });

  it("offers a private security report", () => {
    expect(forms.find(({ name }) => name === "config.yml")?.text).toContain(`${REPOSITORY_URL}/security/advisories/new`);
  });

  it("calls the app Dossier Air, and asks nothing about ways of running it that are gone", () => {
    for (const { name, text } of forms) {
      expect(text.match(/\bDossier\b(?! Air)/g), name).toBeNull();
      expect(text.match(/docker|caprover|coolify|dokploy/gi), name).toBeNull();
    }
  });
});
