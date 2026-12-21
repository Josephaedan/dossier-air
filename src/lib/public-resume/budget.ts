// Pure math for the monthly Visitor budget (#18, ADR-0009).
// Costs are tracked in integer microdollars (1 USD = 1,000,000 microdollars)
// so SQL SUM stays exact with zero floating-point drift.

import type { UsageEntry } from "@/lib/usage";

export const MICRO_USD_PER_USD = 1_000_000;

/** Charged when a provider reports neither input nor output token counts ($0.02). */
const UNKNOWN_USAGE_FLOOR_MICRO_USD = 20_000;

/**
 * Rates per 1,000,000 tokens in integer microdollars (so $3/1M is 3_000_000).
 * More specific prefixes come before shorter ones (e.g. `gpt-4o-mini` before `gpt-4o`).
 */
const MODEL_RATES: readonly { prefix: string; input: number; output: number }[] = [
  { prefix: "claude-opus", input: 15_000_000, output: 75_000_000 },
  { prefix: "claude-sonnet", input: 3_000_000, output: 15_000_000 },
  { prefix: "claude-haiku", input: 800_000, output: 4_000_000 },
  { prefix: "gpt-4o-mini", input: 150_000, output: 600_000 },
  { prefix: "gpt-4o", input: 2_500_000, output: 10_000_000 },
  { prefix: "gpt-4.1", input: 2_000_000, output: 8_000_000 },
  { prefix: "gpt-5", input: 1_250_000, output: 10_000_000 },
  { prefix: "mistral-large", input: 2_000_000, output: 6_000_000 },
  { prefix: "mistral-small", input: 200_000, output: 600_000 },
  { prefix: "gemini-2.5-pro", input: 1_250_000, output: 10_000_000 },
  { prefix: "gemini-2.5-flash", input: 300_000, output: 2_500_000 },
];

/** Conservative default when a model isn't in the table ($3/1M input, $15/1M output). */
const DEFAULT_RATE = { input: 3_000_000, output: 15_000_000 };

/** The UTC calendar month key for the Visitor budget, e.g. `"2026-12"`. */
export function budgetMonth(now = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** First instant of the next UTC month (`00:00:00.000Z`). */
export function nextMonthReset(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0));
}

function rateFor(model: string): { input: number; output: number } {
  const normalized = model.trim().toLowerCase();
  const slash = normalized.lastIndexOf("/");
  const bare = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  return MODEL_RATES.find((entry) => bare.startsWith(entry.prefix)) ?? DEFAULT_RATE;
}

/** Estimates a single answered AI request's cost in integer microdollars. */
export function estimateUsageCostMicroUsd(entry: Pick<UsageEntry, "model" | "input" | "output">): number {
  if (entry.input === null && entry.output === null) return UNKNOWN_USAGE_FLOOR_MICRO_USD;
  const rate = rateFor(entry.model);
  const inputTokens = Math.max(0, entry.input ?? 0);
  const outputTokens = Math.max(0, entry.output ?? 0);
  return Math.ceil((inputTokens * rate.input + outputTokens * rate.output) / MICRO_USD_PER_USD);
}

/** Formats a US dollar amount for display, e.g. `"$1.25"`. */
export function formatUsd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}
