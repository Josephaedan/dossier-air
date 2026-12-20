import { describe, expect, it } from "vitest";

import { isStagedImport, stagedImportPath, STAGED_IMPORT_MAX_BYTES } from "./import-staging";

describe("staged imports (A9)", () => {
  it("makes a private path under imports/ for each upload", () => {
    const path = stagedImportPath("0b6f1d2e-aaaa-4bbb-8ccc-123456789abc");
    expect(path).toBe("imports/0b6f1d2e-aaaa-4bbb-8ccc-123456789abc.json");
    expect(isStagedImport(path)).toBe(true);
  });

  it("accepts only those paths, so a request can't read other files in the store", () => {
    expect(isStagedImport("backups/dossier-backup-nightly-2026-09-28-030000.json")).toBe(false);
    expect(isStagedImport("imports/../backups/x.json")).toBe(false);
    expect(isStagedImport("imports/a.txt")).toBe(false);
    expect(isStagedImport("imports/nested/a.json")).toBe(false);
  });

  it("allows bigger files than a request body", () => {
    expect(STAGED_IMPORT_MAX_BYTES).toBeGreaterThan(10 * 1024 * 1024);
  });
});
