import "server-only";

import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import type { UsageEntry } from "@/lib/usage";

import { budgetMonth, estimateUsageCostMicroUsd, MICRO_USD_PER_USD, nextMonthReset } from "./budget";

export type VisitorBudgetStatus = {
  month: string;
  spentUsd: number;
  budgetUsd: number;
  remainingUsd: number;
  paused: boolean;
  resetsAt: string;
};

/**
 * Records one answered AI request made for a Visitor in `VisitorUsage`, never
 * in the Owner's `AiUsage`. Resolves either way so tracking never fails a
 * tailoring request (#18, ADR-0009).
 */
export async function recordVisitorUsage(
  { task, provider, model, input, output }: UsageEntry,
  now = new Date(),
): Promise<void> {
  try {
    await prisma.visitorUsage.create({
      data: {
        month: budgetMonth(now),
        task,
        provider,
        model,
        inputTokens: input,
        outputTokens: output,
        costMicroUsd: estimateUsageCostMicroUsd({ provider, model, input, output }),
      },
    });
  } catch (error) {
    logServerError("Visitor budget", error);
  }
}

/** Loads this UTC month's Visitor spend against `budgetUsd`. */
export async function loadVisitorBudgetStatus(
  budgetUsd: number,
  now = new Date(),
): Promise<VisitorBudgetStatus> {
  const month = budgetMonth(now);
  const { _sum } = await prisma.visitorUsage.aggregate({
    where: { month },
    _sum: { costMicroUsd: true },
  });
  const spentMicroUsd = _sum.costMicroUsd ?? 0;
  const budgetMicroUsd = Math.round(budgetUsd * MICRO_USD_PER_USD);
  return {
    month,
    spentUsd: spentMicroUsd / MICRO_USD_PER_USD,
    budgetUsd,
    remainingUsd: Math.max(0, (budgetMicroUsd - spentMicroUsd) / MICRO_USD_PER_USD),
    paused: spentMicroUsd >= budgetMicroUsd,
    resetsAt: nextMonthReset(now).toISOString(),
  };
}
