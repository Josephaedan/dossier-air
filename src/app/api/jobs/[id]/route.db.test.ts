import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getSession } from "@/lib/auth/session";
import { createTestClient, resetDatabase } from "@/test/db";

import { GET } from "./route";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));

const context = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (path: string) => new NextRequest(`http://localhost:3000${path}`);

beforeEach(async () => {
  await resetDatabase(db.client!);
  vi.mocked(getSession).mockResolvedValue({ persistent: false, issuedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) });
});
afterAll(() => db.client!.$disconnect());

describe("GET /api/jobs/[id] (polled by the job screens, A6b)", () => {
  it("gives the Owner a running job's state and progress", async () => {
    const row = await db.client!.job.create({
      data: { type: "test-poll", status: "RUNNING", step: "Reading the posting", input: {} },
    });
    const response = await GET(request(`/api/jobs/${row.id}`), context(row.id));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: row.id,
      type: "test-poll",
      status: "RUNNING",
      step: "Reading the posting",
      error: null,
      result: null,
    });
  });

  it("gives the Owner a finished job's result", async () => {
    const row = await db.client!.job.create({
      data: { type: "test-poll", status: "DONE", step: "Writing", input: {}, result: { ok: true } },
    });
    const response = await GET(request(`/api/jobs/${row.id}`), context(row.id));
    expect(await response.json()).toMatchObject({ id: row.id, status: "DONE", step: "Writing", result: { ok: true } });
  });

  it("gives the Owner a failed job's error", async () => {
    const row = await db.client!.job.create({
      data: { type: "test-poll", status: "FAILED", error: "Something went wrong while working on this. Try again.", input: {} },
    });
    const response = await GET(request(`/api/jobs/${row.id}`), context(row.id));
    expect(await response.json()).toMatchObject({ status: "FAILED", error: "Something went wrong while working on this. Try again." });
  });

  it("refuses a request without a session (401)", async () => {
    const row = await db.client!.job.create({ data: { type: "test-poll", input: {} } });
    vi.mocked(getSession).mockResolvedValue(null);
    const response = await GET(request(`/api/jobs/${row.id}`), context(row.id));
    expect(response.status).toBe(401);
    expect(await response.json()).not.toHaveProperty("status");
  });

  it("answers 404 for a job that doesn't exist", async () => {
    const response = await GET(request("/api/jobs/nope"), context("nope"));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "That job doesn't exist." });
  });
});
