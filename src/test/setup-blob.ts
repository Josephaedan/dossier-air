import { vi } from "vitest";

// Every database and node test gets an in-memory Blob store, never the real one.
vi.mock("@/lib/blob-store", async () => {
  const { testBlobStore } = await import("@/test/blob");
  return { blobStore: () => testBlobStore, vercelBlobStore: testBlobStore, blobStoreConfigured: () => testBlobStore.isConfigured() };
});
