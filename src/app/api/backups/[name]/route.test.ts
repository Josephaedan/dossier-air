import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { backupPath } from "@/lib/backup-paths";
import { getSession } from "@/lib/auth/session";
import { testBlobStore } from "@/test/blob";

import { GET } from "./route";

vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));

const NAME = "dossier-backup-nightly-2026-09-28-030000.json";
const get = (name: string) => GET(new NextRequest(`http://localhost:3000/api/backups/${name}`), { params: Promise.resolve({ name }) });

beforeEach(async () => {
  testBlobStore.clear();
  await testBlobStore.put(backupPath(NAME), '{"schemaVersion":17}', { contentType: "application/json" });
  vi.mocked(getSession).mockResolvedValue({ persistent: false, issuedAt: new Date(), expiresAt: new Date() });
});

describe("GET /api/backups/[name] (issue #12)", () => {
  it("hands over a backup from private Blob storage as a JSON file", async () => {
    const response = await get(NAME);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("content-disposition")).toContain(`filename="${NAME}"`);
    expect(await response.text()).toBe('{"schemaVersion":17}');
    // Unlike a zip, a backup stays where it is: it's kept for the retention.
    expect(testBlobStore.pathnames("backups/")).toEqual([backupPath(NAME)]);
  });

  it("says so for a backup that isn't there", async () => {
    expect((await get("dossier-backup-nightly-2026-01-01-000000.json")).status).toBe(404);
  });

  it("serves nothing but a backup's own name, never another file in the store", async () => {
    await testBlobStore.put("imports/0b6f.json", "{}", { contentType: "application/json" });
    expect((await get("..%2Fimports%2F0b6f.json")).status).toBe(404);
    expect((await get("0b6f.json")).status).toBe(404);
  });

  it("refuses a signed-out request", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    expect((await get(NAME)).status).toBe(401);
  });
});
