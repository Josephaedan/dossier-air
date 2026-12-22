import { afterEach, describe, expect, it, vi } from "vitest";

// setup-blob.ts replaces this module with the test store, so load the real one.
const { blobStoreConfigured } = await vi.importActual<typeof import("@/lib/blob-store")>("@/lib/blob-store");

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("blobStoreConfigured", () => {
  it("is on with a read-write token alone", () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "vercel_blob_rw_test");
    vi.stubEnv("BLOB_STORE_ID", undefined);
    expect(blobStoreConfigured()).toBe(true);
  });

  it("is on with a store ID alone (OIDC auth)", () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", undefined);
    vi.stubEnv("BLOB_STORE_ID", "store_test");
    expect(blobStoreConfigured()).toBe(true);
  });

  it("is off with neither", () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", undefined);
    vi.stubEnv("BLOB_STORE_ID", undefined);
    expect(blobStoreConfigured()).toBe(false);
  });

  it("is off when both are empty strings", () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    vi.stubEnv("BLOB_STORE_ID", "");
    expect(blobStoreConfigured()).toBe(false);
  });
});
