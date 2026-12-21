import { describe, expect, it } from "vitest";

import { migrationDatabaseUrl } from "./migration-url";

describe("migrationDatabaseUrl", () => {
  it("prefers DIRECT_URL", () => {
    expect(
      migrationDatabaseUrl({ DIRECT_URL: "direct", DATABASE_URL_UNPOOLED: "unpooled", DATABASE_URL: "pooled" }),
    ).toBe("direct");
  });

  it("falls back to Neon's DATABASE_URL_UNPOOLED when DIRECT_URL is unset", () => {
    expect(migrationDatabaseUrl({ DATABASE_URL_UNPOOLED: "unpooled", DATABASE_URL: "pooled" })).toBe("unpooled");
  });

  it("falls back to DATABASE_URL when neither direct variable is set", () => {
    expect(migrationDatabaseUrl({ DATABASE_URL: "pooled" })).toBe("pooled");
  });

  it("treats an empty direct variable as unset", () => {
    expect(migrationDatabaseUrl({ DIRECT_URL: "", DATABASE_URL_UNPOOLED: "", DATABASE_URL: "pooled" })).toBe("pooled");
  });

  it("returns undefined when no database URL is set", () => {
    expect(migrationDatabaseUrl({})).toBeUndefined();
  });
});
