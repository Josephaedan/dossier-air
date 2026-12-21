import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestClient, resetDatabase } from "@/test/db";

import { loadVisitorBudgetStatus, recordVisitorUsage } from "./budget-data";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
const logServerError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/log", () => ({ logServerError }));

const prisma = () => db.client!;

beforeEach(async () => {
  logServerError.mockClear();
  await resetDatabase(prisma());
});
afterAll(() => prisma().$disconnect());

describe("Visitor budget storage (#18)", () => {
  const dec2026 = new Date("2026-12-15T12:00:00.000Z");
  const jan2027 = new Date("2027-01-01T00:00:00.000Z");

  it("records Visitor AI calls only in VisitorUsage and never in Owner AiUsage", async () => {
    await recordVisitorUsage(
      { task: "tailor-resume", provider: "ANTHROPIC", model: "claude-sonnet-4-5", input: 100_000, output: 10_000 },
      dec2026,
    );

    const rows = await prisma().visitorUsage.findMany({ omit: { id: true, createdAt: true } });
    expect(rows).toEqual([
      {
        month: "2026-12",
        task: "tailor-resume",
        provider: "ANTHROPIC",
        model: "claude-sonnet-4-5",
        inputTokens: 100_000,
        outputTokens: 10_000,
        // 100k * $3/1M + 10k * $15/1M = $0.30 + $0.15 = 450,000 microUSD
        costMicroUsd: 450_000,
      },
    ]);
    expect(await prisma().aiUsage.count()).toBe(0);
  });

  it("logs and swallows database errors so usage tracking never fails a tailoring request", async () => {
    const create = vi.spyOn(prisma().visitorUsage, "create").mockRejectedValueOnce(new Error("connection lost"));
    await expect(
      recordVisitorUsage({ task: "extract-posting", provider: "OPENAI", model: "gpt-4o", input: 1000, output: 500 }, dec2026),
    ).resolves.toBeUndefined();
    expect(logServerError).toHaveBeenCalledTimes(1);
    create.mockRestore();
  });

  it("sums only the current UTC month, ignores Owner AiUsage, pauses at budget, and resets next month", async () => {
    // Owner spending must never affect Visitor budget.
    await prisma().aiUsage.create({
      data: { task: "tailor-resume", provider: "ANTHROPIC", model: "claude-opus-4", inputTokens: 1_000_000, outputTokens: 1_000_000, createdAt: dec2026 },
    });

    await recordVisitorUsage(
      { task: "extract-posting", provider: "ANTHROPIC", model: "claude-sonnet-4-5", input: 1_000_000, output: 0 },
      dec2026,
    ); // $3.00
    await recordVisitorUsage(
      { task: "tailor-resume", provider: "ANTHROPIC", model: "claude-sonnet-4-5", input: 0, output: 100_000 },
      dec2026,
    ); // $1.50

    const under = await loadVisitorBudgetStatus(5, dec2026);
    expect(under).toEqual({
      month: "2026-12",
      spentUsd: 4.5,
      budgetUsd: 5,
      remainingUsd: 0.5,
      paused: false,
      resetsAt: "2027-01-01T00:00:00.000Z",
    });

    await recordVisitorUsage(
      { task: "tailor-resume", provider: "ANTHROPIC", model: "claude-sonnet-4-5", input: 100_000, output: 20_000 },
      dec2026,
    ); // $0.60 -> total $5.10

    const spent = await loadVisitorBudgetStatus(5, dec2026);
    expect(spent).toEqual({
      month: "2026-12",
      spentUsd: 5.1,
      budgetUsd: 5,
      remainingUsd: 0,
      paused: true,
      resetsAt: "2027-01-01T00:00:00.000Z",
    });

    // Next UTC month starts fresh at $0 spent.
    const nextMonth = await loadVisitorBudgetStatus(5, jan2027);
    expect(nextMonth).toEqual({
      month: "2027-01",
      spentUsd: 0,
      budgetUsd: 5,
      remainingUsd: 5,
      paused: false,
      resetsAt: "2027-02-01T00:00:00.000Z",
    });
  });

  it("treats a zero or negative budget as immediately paused even with zero spend", async () => {
    expect(await loadVisitorBudgetStatus(0, dec2026)).toEqual({
      month: "2026-12",
      spentUsd: 0,
      budgetUsd: 0,
      remainingUsd: 0,
      paused: true,
      resetsAt: "2027-01-01T00:00:00.000Z",
    });
    expect((await loadVisitorBudgetStatus(-1, dec2026)).paused).toBe(true);
  });
});
