import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { getSession } from "@/lib/auth/session";
import { getJob } from "@/lib/jobs/runner";
import { testBlobStore } from "@/test/blob";

import { GET } from "./route";

vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/jobs/runner", () => ({ getJob: vi.fn(), defineJob: <T,>(definition: T) => definition }));
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));

const get = (id: string) => GET(new NextRequest(`http://localhost:3000/api/downloads/${id}`), { params: Promise.resolve({ id }) });
const done = { id: "job-1", type: "zip-pdfs", status: "DONE", step: null, error: null, result: { file: "abc-123.zip", fileName: "dossier-pdfs-2026-09-28.zip", documents: 2 } } as const;

beforeEach(async () => {
  testBlobStore.clear();
  await testBlobStore.put("downloads/abc-123.zip", "PK zip", { contentType: "application/zip" });
  vi.mocked(getSession).mockResolvedValue({ persistent: false, issuedAt: new Date(), expiresAt: new Date() });
  vi.mocked(getJob).mockResolvedValue(done);
});

describe("GET /api/downloads/[id] (E10-5)", () => {
  it("hands over the zip from private Blob storage once, then removes it", async () => {
    const response = await get("job-1");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toContain('filename="dossier-pdfs-2026-09-28.zip"');
    expect(await response.text()).toBe("PK zip");
    expect(testBlobStore.pathnames("downloads/")).toEqual([]);
    expect((await get("job-1")).status).toBe(410);
  });

  it("serves nothing but finished zip jobs", async () => {
    vi.mocked(getJob).mockResolvedValue({ ...done, type: "refine" });
    expect((await get("job-1")).status).toBe(404);
    vi.mocked(getJob).mockResolvedValue({ ...done, status: "RUNNING" });
    expect((await get("job-1")).status).toBe(404);
    vi.mocked(getJob).mockResolvedValue({ ...done, result: { ...done.result, file: "../../etc/passwd" } });
    expect((await get("job-1")).status).toBe(404);
  });
});
