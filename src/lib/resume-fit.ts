import { citationText } from "@/lib/citation";
import { paidRoles, type DateSpan, type ProfileData } from "@/lib/profile";
import { customKey } from "@/lib/resume-sections";

// What to leave out when a Base resume runs over one page even at its tightest
// (#88). The rules are simple ones, about age, length and place, so they need
// no AI provider; nothing is ever left out without the Owner's say.

/** A part of the resume as the page lays it out: an item, or one of its bullets by its place on the resume. */
export type MeasuredPart = { unit: string; bullet?: number; column: number; /** The height it frees, in page units. */ space: number };

export type CutCandidate = {
  id: string;
  label: string;
  /** Why it's among the first to go. */
  why: string;
  /** Lower goes first. */
  rank: number;
  space: number;
  column: number;
  /** The items it leaves out, by item key; none for a bullet. */
  keys: string[];
  /** The bullet it leaves out, by its place among the bullets the resume shows. */
  bullet?: { unit: string; index: number };
};

export type FitCuts = { /** Whether these make it fit. */ enough: boolean; cuts: CutCandidate[] };

/**
 * The fewest of the least valuable candidates that free what each column runs
 * over by: taken in order until there's room, and then without the ones
 * that room turned out not to need, the most valuable first.
 */
export function recommendCuts(over: readonly number[], candidates: readonly CutCandidate[]): FitCuts {
  let enough = true;
  const cuts = over.flatMap((needed, column) => {
    if (needed <= 0) return [];
    const freed = (chosen: readonly CutCandidate[]) => chosen.reduce((sum, cut) => sum + cut.space, 0);
    let chosen: CutCandidate[] = [];
    for (const candidate of candidates.filter((entry) => entry.column === column).sort((a, b) => a.rank - b.rank)) {
      if (freed(chosen) >= needed) break;
      // An entry takes its bullets with it.
      chosen = [...chosen.filter((cut) => !cut.bullet || !candidate.keys.includes(cut.bullet.unit)), candidate];
    }
    for (const cut of [...chosen].reverse()) {
      const rest = chosen.filter((entry) => entry !== cut);
      if (freed(rest) >= needed) chosen = rest;
    }
    if (freed(chosen) < needed) enough = false;
    return chosen;
  });
  return { enough, cuts: cuts.sort((a, b) => a.rank - b.rank) };
}

/** When something ended, for telling which is the most recent: later is larger, and what's still going on is the latest. */
const ended = (span: DateSpan) => (span.current ? Infinity : (span.endYear ?? span.startYear ?? 0) * 12 + (span.endMonth ?? 0));
/** The same, with what started later first among those still going on. */
const byRecency = (a: DateSpan, b: DateSpan) => {
  const [left, right] = [ended(a), ended(b)];
  return left === right ? (b.startYear ?? 0) * 12 + (b.startMonth ?? 0) - (a.startYear ?? 0) * 12 - (a.startMonth ?? 0) : right - left;
};

/** The bullets a role keeps before whole entries go: more for the most recent one. */
const BULLETS_KEPT = { recent: 4, older: 3 };

/**
 * What could go, the least valuable first: older roles' extra bullets, older
 * projects, expired certifications, references, volunteering, publications
 * and custom items, bullets again, older roles, and at last the rest. Never
 * the most recent role, nor a role's only bullet.
 *
 * `profile` is what's on the resume now (`curatedProfile`), `measured` how it's laid out.
 */
export function cutCandidates(profile: ProfileData, measured: readonly MeasuredPart[], today: Date): CutCandidate[] {
  const candidates: CutCandidate[] = [];
  const add = (unit: string, rank: number, label: string, why: string, keys = [unit]) => {
    const part = measured.find((entry) => entry.unit === unit && entry.bullet === undefined);
    if (part) candidates.push({ id: unit, label, why, rank, space: part.space, column: part.column, keys });
  };
  const addBullet = (unit: string, index: number, rank: number, label: string, why: string) => {
    const part = measured.find((entry) => entry.unit === unit && entry.bullet === index);
    if (part) candidates.push({ id: `${unit}#${index}`, label, why, rank, space: part.space, column: part.column, keys: [], bullet: { unit, index } });
  };

  // Within a step, the older or the further down goes first: ranks are the step, plus a share of it.
  const within = (step: number, place: number, of: number) => step * 100 + (1 - (place + 1) / (of + 1)) * 99;

  const roles = [...paidRoles(profile.experience)].sort(byRecency);
  roles.forEach((entry, age) => {
    const unit = `experience:${entry.id}`;
    const name = [entry.role, entry.company].map((part) => part.trim()).filter(Boolean).join(", ") || "Untitled role";
    const bullets = entry.bullets.split("\n").map((line) => citationText(line.trim())).filter(Boolean);
    const kept = age === 0 ? BULLETS_KEPT.recent : BULLETS_KEPT.older;
    bullets.forEach((text, index) => {
      if (index === 0) return;
      const extra = index >= kept;
      const step = extra ? (age === 0 ? 6 : 0) : age === 0 ? 10 : 7;
      // The oldest role's last bullet first, and one role after the other.
      const place = within(step, age * 100 + index, roles.length * 100 + 100);
      addBullet(unit, index, place, `“${text.length > 70 ? `${text.slice(0, 67).trimEnd()}…` : text}”`, `Bullet ${index + 1} of ${bullets.length} of ${age === 0 ? "your latest role" : "an older role"}: ${name}`);
    });
    if (age > 0) add(unit, within(8, age, roles.length), name, "An older role");
  });

  const projects = [...profile.projects].sort(byRecency);
  projects.forEach((entry, age) => add(`project:${entry.id}`, within(age === 0 ? 9 : 1, age, projects.length), entry.name.trim() || "Untitled project", age === 0 ? "Your latest project" : "An older project"));

  const now = today.getFullYear() * 12 + today.getMonth() + 1;
  profile.certifications.forEach((entry, place, all) => {
    const expired = entry.expiryYear !== null && entry.expiryYear * 12 + (entry.expiryMonth ?? 12) < now;
    add(`certification:${entry.id}`, within(expired ? 2 : 5, place, all.length), entry.name.trim(), expired ? "It has expired" : "One of your certifications");
  });

  add("references", 300, "Your references", "Employers ask for them later", profile.references.map((entry) => `reference:${entry.id}`));

  profile.experience
    .filter((entry) => entry.volunteering)
    .sort(byRecency)
    .forEach((entry, age, all) => add(`experience:${entry.id}`, within(4, age, all.length), [entry.role, entry.company].filter(Boolean).join(", "), "Volunteering"));
  profile.publications.forEach((entry, place, all) => add(`publication:${entry.id}`, within(4, place, all.length), citationText(entry.citation), "One of your publications"));
  for (const section of profile.customSections) {
    if (section.format === "INLINE") continue;
    section.items.forEach((item, place, all) => add(`item:${item.id}`, within(5, place, all.length), citationText(item.title) || "Untitled", `In ${section.title.trim() || customKey(section.id)}`));
  }

  const education = [...profile.education].sort(byRecency);
  education.forEach((entry, age) => age > 0 && add(`education:${entry.id}`, within(9, age, education.length), [entry.degree, entry.school].filter(Boolean).join(", "), "Older education"));

  return candidates.sort((a, b) => a.rank - b.rank);
}
