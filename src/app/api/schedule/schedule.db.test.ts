import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { FoundPosting } from "@/lib/job-search/search";
import { keepFound } from "@/lib/library";
import { createTestClient, resetDatabase } from "@/test/db";

import { POST as archivePost } from "./archive/route";

// The schedule endpoints (ADR-0003) with the real database: called twice, the
// work is done once. Called late or not at all, nothing else changes.

const state = vi.hoisted(() => ({ secret: "c".repeat(32) }));
vi.mock("@/lib/env", () => ({ env: { get CRON_SECRET() { return state.secret; }, DOSSIER_SECRET: "a".repeat(32) } }));
vi.mock("@/lib/log", () => ({ logServerError: vi.fn() }));

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
const prisma = () => db.client!;

const DAY_MS = 86_400_000;
const posting = (id: string): FoundPosting => ({
  source: "JSEARCH",
  externalId: id,
  title: `Designer ${id}`,
  company: `Company ${id}`,
  place: "Berlin",
  remote: null,
  salary: "",
  postedAt: null,
  url: `https://jobs.example/${id}`,
  via: "",
  description: `All of ${id}.`,
  complete: true,
});

beforeEach(() => resetDatabase(prisma()));
afterAll(() => prisma().$disconnect());

const call = (authorization?: string) =>
  archivePost(new Request("https://dossier.example.com/api/schedule/archive", { method: "POST", headers: authorization ? { authorization } : {} }));

describe("POST /api/schedule/archive (ADR-0003)", () => {
  it("moves each untouched posting once, however often it's called", async () => {
    const search = await prisma().postingSearch.create({ data: { query: { keywords: "designer" } }, select: { id: true } });
    await keepFound(search.id, "JSEARCH", [posting("old")], { now: new Date(Date.now() - 400 * DAY_MS) });
    const bearer = `Bearer ${state.secret}`;

    const first = await call(bearer);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual(expect.objectContaining({ result: { moved: 1 } }));

    const second = await call(bearer);
    expect(await second.json()).toEqual(expect.objectContaining({ result: { moved: 0 } }));
    const row = await prisma().posting.findFirstOrThrow({ where: { externalId: "old" } });
    expect(row.archivedAt).not.toBeNull();
  });

  it("does nothing for a caller without the secret", async () => {
    const search = await prisma().postingSearch.create({ data: { query: { keywords: "designer" } }, select: { id: true } });
    await keepFound(search.id, "JSEARCH", [posting("kept")], { now: new Date(Date.now() - 400 * DAY_MS) });
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
    const row = await prisma().posting.findFirstOrThrow({ where: { externalId: "kept" } });
    expect(row.archivedAt).toBeNull();
  });
});
