import { describe, expect, it } from "vitest";

import { MemoryBlobStore } from "./blob";

describe("MemoryBlobStore", () => {
  it("deletes every file under a prefix and nothing else (the Blob store's deleteAll)", async () => {
    const store = new MemoryBlobStore();
    await store.put("backups/a.json", "{}");
    await store.put("backups/b.json", "{}");
    await store.put("imports/c.json", "{}");
    await store.deleteAll("backups/");
    expect(store.pathnames()).toEqual(["imports/c.json"]);
  });
});
