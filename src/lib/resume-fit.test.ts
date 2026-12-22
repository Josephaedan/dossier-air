import { describe, expect, it } from "vitest";

import { demoProfile } from "./demo-profile";
import { cutCandidates, recommendCuts, type CutCandidate, type MeasuredPart } from "./resume-fit";

const cut = (id: string, rank: number, space: number, more: Partial<CutCandidate> = {}): CutCandidate => ({ id, label: id, why: "", rank, space, column: 0, keys: [id], ...more });

describe("the cuts recommended to fit one page (#88)", () => {
  it("recommends the least valuable first, and only as many as it takes", () => {
    expect(recommendCuts([25], [cut("c", 3, 50), cut("a", 1, 15), cut("b", 2, 15)])).toMatchObject({ enough: true, cuts: [{ id: "a" }, { id: "b" }] });
    // The small one isn't needed once the big one goes.
    expect(recommendCuts([40], [cut("a", 1, 15), cut("b", 2, 60)])).toMatchObject({ enough: true, cuts: [{ id: "b" }] });
  });

  it("says when nothing it can recommend is enough", () => {
    expect(recommendCuts([100], [cut("a", 1, 15)])).toMatchObject({ enough: false, cuts: [{ id: "a" }] });
    expect(recommendCuts([100], [])).toEqual({ enough: false, cuts: [] });
  });

  it("only cuts from the column that runs over", () => {
    expect(recommendCuts([0, 10], [cut("side", 1, 20), cut("main", 2, 20, { column: 1 })])).toMatchObject({ enough: true, cuts: [{ id: "main" }] });
    expect(recommendCuts([0, 0], [cut("side", 1, 20)])).toEqual({ enough: true, cuts: [] });
  });

  it("doesn't count a bullet's space twice when its whole entry goes", () => {
    const bullet = cut("b", 1, 20, { keys: [], bullet: { unit: "x", index: 0 } });
    expect(recommendCuts([55], [bullet, cut("x", 2, 50)])).toMatchObject({ enough: false, cuts: [{ id: "x" }] });
  });
});

describe("what could be cut (#88)", () => {
  const profile = demoProfile();
  const measured: MeasuredPart[] = [
    ...profile.experience.flatMap((entry) => [
      { unit: `experience:${entry.id}`, column: 0, space: 80 },
      ...entry.bullets.split("\n").map((_, index) => ({ unit: `experience:${entry.id}`, bullet: index, column: 0, space: 14 })),
    ]),
    ...profile.projects.map((entry) => ({ unit: `project:${entry.id}`, column: 0, space: 60 })),
    ...profile.certifications.map((entry) => ({ unit: `certification:${entry.id}`, column: 0, space: 20 })),
  ];
  const candidates = cutCandidates(profile, measured, new Date("2026-12-22"));

  it("never offers the most recent role, wherever it's placed", () => {
    const [current] = profile.experience;
    expect(candidates.some((entry) => entry.keys.includes(`experience:${current.id}`))).toBe(false);
    const reversed = cutCandidates({ ...profile, experience: [...profile.experience].reverse() }, measured, new Date("2026-12-22"));
    expect(reversed.some((entry) => entry.keys.includes(`experience:${current.id}`))).toBe(false);
  });

  it("never takes a role's last bullet", () => {
    for (const entry of profile.experience) {
      const bullets = candidates.filter((candidate) => candidate.bullet?.unit === `experience:${entry.id}`);
      expect(bullets.length).toBeLessThan(entry.bullets.split("\n").length);
    }
  });

  it("puts extra bullets of older roles before older projects, and those before whole roles, each with a reason", () => {
    const long = { ...profile, experience: profile.experience.map((entry) => ({ ...entry, bullets: "a\nb\nc\nd\ne" })), projects: ["latest", "older"].map((id, index) => ({ ...profile.projects[0], id, startYear: 2024 - index, endYear: 2024 - index, current: false })) };
    const parts = [...measured, ...["latest", "older"].map((id) => ({ unit: `project:${id}`, column: 0, space: 60 })), ...long.experience.flatMap((entry) => [0, 1, 2, 3, 4].map((bullet) => ({ unit: `experience:${entry.id}`, bullet, column: 0, space: 14 })))];
    const ranked = cutCandidates(long, parts, new Date("2026-12-22"));
    const last = long.experience.at(-1)!;
    expect(ranked[0]).toMatchObject({ bullet: { unit: `experience:${last.id}`, index: 4 } });
    const place = (test: (entry: CutCandidate) => boolean) => ranked.findIndex(test);
    expect(place((entry) => entry.keys[0] === "project:older")).toBeLessThan(place((entry) => entry.keys[0]?.startsWith("experience:")));
    expect(ranked.every((entry) => entry.why && entry.label)).toBe(true);
  });

  it("offers an expired certification before one that's still valid", () => {
    const [entry] = profile.certifications;
    const both = { ...profile, certifications: [{ ...entry, id: "valid", expiryYear: null, expiryMonth: null }, { ...entry, id: "old", expiryYear: 2020, expiryMonth: 1 }] };
    const parts = ["valid", "old"].map((id) => ({ unit: `certification:${id}`, column: 0, space: 20 }));
    expect(cutCandidates(both, parts, new Date("2026-12-22")).map((candidate) => candidate.id)).toEqual(["certification:old", "certification:valid"]);
  });
});
