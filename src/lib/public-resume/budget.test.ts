import { describe, expect, it } from "vitest";

import {
  budgetMonth,
  estimateUsageCostMicroUsd,
  formatUsd,
  MICRO_USD_PER_USD,
  nextMonthReset,
} from "./budget";

describe("Visitor budget math (#18)", () => {
  it("computes UTC budgetMonth as YYYY-MM", () => {
    expect(budgetMonth(new Date("2026-01-05T00:00:00.000Z"))).toBe("2026-01");
    expect(budgetMonth(new Date("2026-12-31T23:59:59.999Z"))).toBe("2026-12");
  });

  it("computes nextMonthReset as the start of the next UTC month, rolling over year in December", () => {
    expect(nextMonthReset(new Date("2026-04-15T12:34:56.789Z")).toISOString()).toBe("2026-05-01T00:00:00.000Z");
    expect(nextMonthReset(new Date("2026-12-31T23:59:59.999Z")).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("prices common models in microdollars per 1M input/output tokens and strips provider prefixes", () => {
    // claude-sonnet: $3 / 1M input, $15 / 1M output
    expect(
      estimateUsageCostMicroUsd({
        provider: "AI_GATEWAY",
        model: "anthropic/claude-sonnet-4-5",
        input: 1_000_000,
        output: 1_000_000,
      }),
    ).toBe(18 * MICRO_USD_PER_USD);

    // gpt-4o-mini must match before gpt-4o ($0.15 in, $0.60 out)
    expect(
      estimateUsageCostMicroUsd({
        provider: "OPENAI",
        model: "openai/gpt-4o-mini-2024-07-18",
        input: 1_000_000,
        output: 1_000_000,
      }),
    ).toBe(750_000);

    // gpt-4o ($2.50 in, $10 out)
    expect(
      estimateUsageCostMicroUsd({
        provider: "OPENAI",
        model: "gpt-4o",
        input: 1_000_000,
        output: 1_000_000,
      }),
    ).toBe(12_500_000);

    // gemini-2.5-flash ($0.30 in, $2.50 out)
    expect(
      estimateUsageCostMicroUsd({
        provider: "AI_GATEWAY",
        model: "google/gemini-2.5-flash",
        input: 100_000,
        output: 20_000,
      }),
    ).toBe(30_000 + 50_000);

    // Case-insensitive match for claude-haiku ($0.80 in, $4 out)
    expect(
      estimateUsageCostMicroUsd({
        provider: "ANTHROPIC",
        model: "Claude-Haiku-3-5",
        input: 1_000_000,
        output: 0,
      }),
    ).toBe(800_000);

    // mistral-small ($0.20 in, $0.60 out)
    expect(
      estimateUsageCostMicroUsd({
        provider: "MISTRAL",
        model: "mistral-small-latest",
        input: 500_000,
        output: 500_000,
      }),
    ).toBe(400_000);
  });

  it("uses a conservative fallback rate ($3/$15 per 1M) for unknown models", () => {
    expect(
      estimateUsageCostMicroUsd({
        provider: "OPENAI",
        model: "acme/future-model-x",
        input: 1_000_000,
        output: 1_000_000,
      }),
    ).toBe(18 * MICRO_USD_PER_USD);
  });

  it("charges a floor of $0.02 (20,000 microdollars) when both input and output tokens are null", () => {
    expect(
      estimateUsageCostMicroUsd({
        provider: "ANTHROPIC",
        model: "claude-haiku-3-5",
        input: null,
        output: null,
      }),
    ).toBe(20_000);
  });

  it("handles partial token counts (only input or only output reported)", () => {
    // claude-sonnet: $3 / 1M input
    expect(
      estimateUsageCostMicroUsd({
        provider: "JEV",
        model: "claude-sonnet-4-5",
        input: 100_000,
        output: null,
      }),
    ).toBe(300_000);
  });

  it("rounds fractional microdollars up to a non-negative integer", () => {
    // gpt-4o-mini: $0.15 / 1M input => 1 token = 0.15 microdollars -> rounds to 1
    expect(
      estimateUsageCostMicroUsd({
        provider: "OPENAI",
        model: "gpt-4o-mini",
        input: 1,
        output: 0,
      }),
    ).toBe(1);
    expect(
      estimateUsageCostMicroUsd({
        provider: "OPENAI",
        model: "gpt-4o-mini",
        input: 0,
        output: 0,
      }),
    ).toBe(0);
  });

  it("formats USD amounts to two decimal places", () => {
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(1.25)).toBe("$1.25");
    expect(formatUsd(5)).toBe("$5.00");
    expect(formatUsd(12.5)).toBe("$12.50");
  });
});
