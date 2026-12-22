import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// The advisory locks (src/lib/db-lock.ts) are keyed by plain numbers chosen by hand, and two features with the same
// number wait for each other without knowing it. They all start 621746; each must be used by one file only.
const files = (directory: string): string[] =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return name === "generated" ? [] : files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });

describe("advisory lock keys", () => {
  it("are each used by one file", () => {
    const usedBy = new Map<string, Set<string>>();
    for (const path of files("src")) {
      for (const [key] of readFileSync(path, "utf8").matchAll(/\b621746\d{3}\b/g)) {
        usedBy.set(key, (usedBy.get(key) ?? new Set()).add(path.replaceAll("\\", "/")));
      }
    }
    expect(usedBy.size).toBeGreaterThan(5);
    expect([...usedBy].filter(([, paths]) => paths.size > 1).map(([key, paths]) => `${key}: ${[...paths].join(", ")}`)).toEqual([]);
  });
});
