import { describe, expect, it } from "vitest";

import type { Match } from "@/lib/application-data";

import { buildMatchNotes, formatSseEvent, tailorRequestSchema } from "./tailor";

describe("tailorRequestSchema", () => {
  it("accepts non-empty posting text and trims surrounding whitespace", () => {
    expect(tailorRequestSchema.parse({ posting: "  Senior Engineer at Acme  " })).toEqual({
      posting: "Senior Engineer at Acme",
    });
  });

  it("rejects missing, non-string, or whitespace-only postings", () => {
    expect(tailorRequestSchema.safeParse({}).success).toBe(false);
    expect(tailorRequestSchema.safeParse({ posting: "" }).success).toBe(false);
    expect(tailorRequestSchema.safeParse({ posting: "   \n\t  " }).success).toBe(false);
    expect(tailorRequestSchema.safeParse({ posting: 123 }).success).toBe(false);
  });
});

describe("buildMatchNotes", () => {
  it("splits requirements into met and gaps with band, hit, and total", () => {
    const match: Match = {
      items: [
        { requirement: "5+ years TypeScript", result: "covered", skill: null, experienceIds: [], note: "Lead Engineer at Acme", mustHave: true },
        { requirement: "PostgreSQL", result: "partial", skill: "PostgreSQL", experienceIds: [], note: "In your skills", mustHave: false },
        { requirement: "Rust", result: "gap", skill: null, experienceIds: [], note: null, mustHave: true },
      ],
    };

    expect(buildMatchNotes(match)).toEqual({
      band: "Good fit",
      hit: 2,
      total: 3,
      met: [
        { requirement: "5+ years TypeScript", note: "Lead Engineer at Acme", mustHave: true },
        { requirement: "PostgreSQL", note: "In your skills", mustHave: false },
      ],
      gaps: [{ requirement: "Rust", note: null, mustHave: true }],
    });
  });

  it("handles an empty match cleanly", () => {
    expect(buildMatchNotes({ items: [] })).toEqual({
      band: "Not checked yet",
      hit: 0,
      total: 0,
      met: [],
      gaps: [],
    });
  });
});

describe("formatSseEvent", () => {
  it("formats a named SSE event with JSON data and blank line terminator", () => {
    expect(formatSseEvent("progress", { step: "reading", label: "Reading the posting" })).toBe(
      'event: progress\ndata: {"step":"reading","label":"Reading the posting"}\n\n',
    );
  });
});
