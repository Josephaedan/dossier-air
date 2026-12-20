import { describe, expect, it } from "vitest";

import { diffLines, diffWords } from "./text-diff";

describe("diffWords", () => {
  it("marks only the words that differ on each side", () => {
    expect(diffWords("Mar 2021 – Present", "Mar 2021 – Aug 2024")).toEqual({
      before: [
        { text: "Mar 2021 – ", changed: false },
        { text: "Present", changed: true },
      ],
      after: [
        { text: "Mar 2021 – ", changed: false },
        { text: "Aug 2024", changed: true },
      ],
    });
  });

  it("marks the whole value when nothing is shared, and an empty side as empty", () => {
    expect(diffWords("2:1", "First-class honours")).toEqual({
      before: [{ text: "2:1", changed: true }],
      after: [{ text: "First-class honours", changed: true }],
    });
    expect(diffWords("", "Berlin")).toEqual({ before: [], after: [{ text: "Berlin", changed: true }] });
  });

  it("marks the whole value when the two share less than half their words, rather than a few stray ones", () => {
    expect(diffWords("Freight platform for European carriers, 300 people", "Payouts for online marketplaces, 60 people")).toEqual({
      before: [{ text: "Freight platform for European carriers, 300 people", changed: true }],
      after: [{ text: "Payouts for online marketplaces, 60 people", changed: true }],
    });
  });
});

describe("diffLines", () => {
  it("keeps shared lines, marks the rest, and marks the words within a line that was edited", () => {
    const result = diffLines("Led the migration\nCut latency by 30%\nWrote the guide", "Led the migration\nCut latency by 42%\nOwned on-call\nWrote the guide");
    expect(result.before).toEqual([
      { changed: false, parts: [{ text: "Led the migration", changed: false }] },
      {
        changed: true,
        parts: [
          { text: "Cut latency by ", changed: false },
          { text: "30%", changed: true },
        ],
      },
      { changed: false, parts: [{ text: "Wrote the guide", changed: false }] },
    ]);
    expect(result.after).toEqual([
      { changed: false, parts: [{ text: "Led the migration", changed: false }] },
      {
        changed: true,
        parts: [
          { text: "Cut latency by ", changed: false },
          { text: "42%", changed: true },
        ],
      },
      { changed: true, parts: [{ text: "Owned on-call", changed: true }] },
      { changed: false, parts: [{ text: "Wrote the guide", changed: false }] },
    ]);
  });

  it("ignores blank lines and surrounding spaces", () => {
    expect(diffLines("  One \n\nTwo", "One\nTwo").after.every((line) => !line.changed)).toBe(true);
  });
});
