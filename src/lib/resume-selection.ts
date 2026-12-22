import { z } from "zod";

import { citationText } from "@/lib/citation";
import { formatDateRange, paidRoles, resumeCertifications, resumeCustomSections, resumePublications, type ProfileData } from "@/lib/profile";
import { customKey } from "@/lib/resume-sections";
import { inEditorOrder } from "@/lib/skill-groups";

// What's on the Base resume (#88). The profile holds everything; these are the
// Owner's choices of what its Base resume (and so the Latest resume) leaves
// out, and in what order the rest goes. They're a profile setting of their own,
// apart from the sections' layout, which tailored resumes and the Content API
// follow too: those still draw on the whole profile.

const key = z.string().max(200);

export const resumeSelectionSchema = z.object({
  /** The items left out, by item key ("experience:<id>", "item:<id>" for one of a custom section's). */
  hidden: z.array(key).max(5000),
  /** The items' order in the sections that were rearranged, by section key; one it doesn't list goes where the profile has it. */
  order: z.record(key, z.array(key).max(2000)),
  /**
   * The bullets of the entries whose bullets were chosen, by item key, and
   * whether they were moved: until then they follow the profile's order. Bullets have no ids, being lines of text, so they're
   * kept as they read then and recognised by their words (`matched`).
   */
  bullets: z.record(key, z.object({ moved: z.boolean(), lines: z.array(z.object({ text: z.string().max(5000), hidden: z.boolean() })).max(500) })),
});
export type ResumeSelection = z.infer<typeof resumeSelectionSchema>;

/** Nothing chosen: the whole profile, in its own order. */
export const EMPTY_SELECTION: ResumeSelection = { hidden: [], order: {}, bullets: {} };

type SavedBullets = ResumeSelection["bullets"][string];
type Entry = { id: string };
const keyed = (prefix: string) => (entry: Entry) => `${prefix}:${entry.id}`;

/** The item a part of the preview is, or null for one that's no single item: the summary, skills, languages or an inline section. */
export function itemKeyOfUnit(unitId: string): string | null {
  const custom = /^custom-(?:entry|line):(.+)$/.exec(unitId);
  if (custom) return `item:${custom[1]}`;
  return /^(experience|project|education|certification|publication):/.test(unitId) ? unitId : null;
}

const linesOf = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** `current` in the saved order; what the saved order doesn't know goes after what it follows in `current`. */
function arranged(current: readonly string[], saved: readonly string[] = []): string[] {
  const order = [...new Set(saved)].filter((entry) => current.includes(entry));
  current.forEach((entry, index) => {
    if (!order.includes(entry)) order.splice(index === 0 ? 0 : order.indexOf(current[index - 1]) + 1, 0, entry);
  });
  return order;
}

/** A bullet of an entry: its text now, its place among the profile's bullets, and whether this resume leaves it out. */
export type BulletRow = { index: number; text: string; hidden: boolean };

/** How much of two bullets' wording is the same, 0 to 1. */
function likeness(a: string, b: string): number {
  const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const [left, right] = [words(a), words(b)];
  const rest = [...right];
  const shared = left.filter((word) => {
    const at = rest.indexOf(word);
    if (at >= 0) rest.splice(at, 1);
    return at >= 0;
  }).length;
  return left.length + right.length === 0 ? 0 : (2 * shared) / (left.length + right.length);
}

/** Two bullets are the same one, edited, when at least this much of their wording is. */
const SAME_BULLET = 0.5;

/**
 * The entry's bullets as they are now, in this resume's order. A saved bullet
 * is the line that reads the same, or else the unclaimed line most like it, so
 * one edited in the profile keeps its choice; one like none is gone, and a
 * line nothing was saved for is new, and shown.
 */
function matched(lines: readonly string[], { moved, lines: saved }: SavedBullets = { moved: false, lines: [] }): BulletRow[] {
  const free = new Set(lines.keys());
  const claims = new Map<number, number>();
  const claim = (from: number, line: number) => (claims.set(from, line), free.delete(line));
  saved.forEach(({ text }, from) => {
    const same = [...free].find((line) => lines[line] === text);
    if (same !== undefined) claim(from, same);
  });
  const alike = saved
    .flatMap(({ text }, from) => (claims.has(from) ? [] : [...free].map((line) => ({ from, line, score: likeness(text, lines[line]) }))))
    .filter(({ score }) => score >= SAME_BULLET)
    .sort((a, b) => b.score - a.score);
  for (const { from, line } of alike) if (!claims.has(from) && free.has(line)) claim(from, line);

  const hidden = new Set([...claims].flatMap(([from, line]) => (saved[from].hidden ? [String(line)] : [])));
  const order = !moved ? [] : saved.flatMap((_, from) => (claims.has(from) ? [String(claims.get(from))] : []));
  return arranged([...lines.keys()].map(String), order).map((line) => ({ index: Number(line), text: lines[Number(line)], hidden: hidden.has(line) }));
}

/** The text an entry's bullets are written in, by item key; null for an item without bullets. */
function bulletText(profile: ProfileData, itemKey: string): string | null {
  const [prefix, id] = [itemKey.slice(0, itemKey.indexOf(":")), itemKey.slice(itemKey.indexOf(":") + 1)];
  if (prefix === "experience") return profile.experience.find((entry) => entry.id === id)?.bullets ?? null;
  if (prefix === "project") return profile.projects.find((entry) => entry.id === id)?.bullets ?? null;
  if (prefix === "item") return profile.customSections.filter((section) => section.format === "ENTRIES").flatMap((section) => section.items).find((item) => item.id === id)?.details ?? null;
  return null;
}

/** An entry's bullets, the ones left out too, in this resume's order. */
export const bulletRows = (selection: ResumeSelection, profile: ProfileData, itemKey: string): BulletRow[] =>
  matched(linesOf(bulletText(profile, itemKey) ?? ""), selection.bullets[itemKey]);

/** The profile as the Base resume shows it: without what's hidden, in the chosen order. The profile itself doesn't change. */
export function curatedProfile(profile: ProfileData, selection: ResumeSelection): ProfileData {
  const hidden = new Set(selection.hidden);
  const pick = <T extends Entry>(section: string, prefix: string, entries: readonly T[]): T[] => {
    const byKey = new Map(entries.map((entry) => [`${prefix}:${entry.id}`, entry]));
    return arranged([...byKey.keys()], selection.order[section]).flatMap((entry) => (hidden.has(entry) ? [] : [byKey.get(entry)!]));
  };
  const bullets = (itemKey: string, text: string) =>
    selection.bullets[itemKey]
      ? matched(linesOf(text), selection.bullets[itemKey])
          .filter((row) => !row.hidden)
          .map((row) => row.text)
          .join("\n")
      : text;
  return {
    ...profile,
    experience: [
      ...pick("experience", "experience", paidRoles(profile.experience)),
      ...pick("volunteering", "experience", profile.experience.filter((entry) => entry.volunteering)),
    ].map((entry) => ({ ...entry, bullets: bullets(`experience:${entry.id}`, entry.bullets) })),
    projects: pick("projects", "project", profile.projects).map((entry) => ({ ...entry, bullets: bullets(`project:${entry.id}`, entry.bullets) })),
    education: pick("education", "education", profile.education),
    certifications: pick("certifications", "certification", profile.certifications),
    publications: pick("publications", "publication", profile.publications),
    references: pick("references", "reference", profile.references),
    skills: pick("skills", "skill", inEditorOrder(profile.skills)),
    languages: pick("languages", "language", profile.languages),
    customSections: profile.customSections.map((section) => ({
      ...section,
      items: pick(customKey(section.id), "item", section.items).map((item) => (section.format === "ENTRIES" ? { ...item, details: bullets(`item:${item.id}`, item.details) } : item)),
    })),
  };
}

/** An item as the Sections panel lists it. `group` is a skill's: skills only move within theirs. */
export type ItemRow = { key: string; name: string; hint: string; hidden: boolean; group: string; bullets: boolean };

/** Every section's items that resumes can show, the hidden ones too, in this resume's order, by section key. */
export function itemRows(profile: ProfileData, selection: ResumeSelection): Record<string, ItemRow[]> {
  const hidden = new Set(selection.hidden);
  const rows = <T extends Entry>(section: string, prefix: string, entries: readonly T[], describe: (entry: T) => { name: string; hint?: string; group?: string; bullets?: string }): ItemRow[] => {
    const byKey = new Map(entries.map((entry) => [keyed(prefix)(entry), entry]));
    return arranged([...byKey.keys()], selection.order[section]).map((itemKey) => {
      const { name, hint = "", group = "", bullets = "" } = describe(byKey.get(itemKey)!);
      return { key: itemKey, name: name.trim() || "Untitled", hint, hidden: hidden.has(itemKey), group: group.trim(), bullets: linesOf(bullets).length > 0 };
    });
  };
  const joined = (...parts: string[]) => parts.map((part) => part.trim()).filter(Boolean).join(", ");
  const role = (entry: ProfileData["experience"][number]) => ({ name: joined(entry.role, entry.company), hint: formatDateRange(entry), bullets: entry.bullets });
  return {
    experience: rows("experience", "experience", paidRoles(profile.experience), role),
    volunteering: rows("volunteering", "experience", profile.experience.filter((entry) => entry.volunteering), role),
    projects: rows("projects", "project", profile.projects, (entry) => ({ name: entry.name, hint: formatDateRange(entry), bullets: entry.bullets })),
    education: rows("education", "education", profile.education, (entry) => ({ name: joined(entry.degree, entry.school), hint: formatDateRange(entry) })),
    certifications: rows("certifications", "certification", resumeCertifications(profile.certifications), (entry) => ({ name: entry.name, hint: entry.issuer })),
    publications: rows("publications", "publication", resumePublications(profile.publications), (entry) => ({ name: citationText(entry.citation) })),
    references: rows("references", "reference", profile.references, (entry) => ({ name: entry.name, hint: entry.company })),
    skills: rows("skills", "skill", inEditorOrder(profile.skills), (entry) => entry),
    languages: rows("languages", "language", profile.languages, (entry) => ({ name: entry.name })),
    ...Object.fromEntries(
      resumeCustomSections(profile.customSections).map((section) => [
        customKey(section.id),
        rows(customKey(section.id), "item", section.items, (item) => ({ name: citationText(item.title), hint: item.subtitle, bullets: section.format === "ENTRIES" ? item.details : "" })),
      ]),
    ),
  };
}

export const hideItems = (selection: ResumeSelection, keys: readonly string[]): ResumeSelection => ({ ...selection, hidden: [...new Set([...selection.hidden, ...keys])] });
export const showItem = (selection: ResumeSelection, itemKey: string): ResumeSelection => ({ ...selection, hidden: selection.hidden.filter((entry) => entry !== itemKey) });

/** `moved` in its new order; the rest, such as hidden items, keep their places. */
function withMoved<T>(all: readonly T[], moved: readonly T[]): T[] {
  const queue = [...moved];
  const moving = new Set(moved);
  return all.map((entry) => (moving.has(entry) ? queue.shift()! : entry));
}

/** The section with `keys`, some of its items, in their new order. */
export const moveItems = (selection: ResumeSelection, profile: ProfileData, section: string, keys: readonly string[]): ResumeSelection => ({
  ...selection,
  order: { ...selection.order, [section]: withMoved((itemRows(profile, selection)[section] ?? []).map((row) => row.key), keys) },
});

const without = <T>(record: Record<string, T>, gone: string) => Object.fromEntries(Object.entries(record).filter(([entry]) => entry !== gone));

/** "Back to the profile's order" for a section. */
export const resetItemOrder = (selection: ResumeSelection, section: string): ResumeSelection => ({ ...selection, order: without(selection.order, section) });

/** Saves an entry's bullets, or forgets them when they're as the profile has them. */
function withBullets(selection: ResumeSelection, itemKey: string, rows: readonly BulletRow[]): ResumeSelection {
  const moved = rows.some((row, place) => row.index !== place);
  const asProfile = !moved && rows.every((row) => !row.hidden);
  return { ...selection, bullets: { ...without(selection.bullets, itemKey), ...(asProfile ? {} : { [itemKey]: { moved, lines: rows.map(({ text, hidden }) => ({ text, hidden })) } }) } };
}

const withBullet = (hidden: boolean) => (selection: ResumeSelection, profile: ProfileData, itemKey: string, index: number) =>
  withBullets(
    selection,
    itemKey,
    bulletRows(selection, profile, itemKey).map((row) => (row.index === index ? { ...row, hidden } : row)),
  );

/** Leaves out the bullet at `index` among the entry's bullets in the profile. */
export const hideBullet = withBullet(true);
export const showBullet = withBullet(false);

/** An entry's bullets with `indexes`, some of them, in their new order. */
export function moveBullets(selection: ResumeSelection, profile: ProfileData, itemKey: string, indexes: readonly number[]): ResumeSelection {
  const rows = bulletRows(selection, profile, itemKey);
  const byIndex = new Map(rows.map((row) => [row.index, row]));
  return withBullets(selection, itemKey, withMoved(rows.map((row) => row.index), indexes).map((index) => byIndex.get(index)!));
}

export const resetBulletOrder = (selection: ResumeSelection, profile: ProfileData, itemKey: string): ResumeSelection =>
  withBullets(selection, itemKey, bulletRows(selection, profile, itemKey).sort((a, b) => a.index - b.index));

/** The bullets' choices after a translation, which keeps the lines but none of their words: `texts` are the new bullets by item key. */
export function translatedBullets(selection: ResumeSelection, before: ProfileData, texts: ReadonlyMap<string, string>): ResumeSelection {
  const bullets = Object.entries(selection.bullets).map(([itemKey, saved]) => {
    const [rows, lines] = [bulletRows(selection, before, itemKey), linesOf(texts.get(itemKey) ?? "")];
    return [itemKey, lines.length === rows.length ? { ...saved, lines: rows.map(({ index, hidden }) => ({ text: lines[index], hidden })) } : saved] as const;
  });
  return { ...selection, bullets: Object.fromEntries(bullets) };
}

/** The choices for a copy of the profile, whose rows have ids of their own: `rename` gives an item's or section's new key. */
export const renamedSelection = ({ hidden, order, bullets }: ResumeSelection, rename: (key: string) => string): ResumeSelection => ({
  hidden: hidden.map(rename),
  order: Object.fromEntries(Object.entries(order).map(([section, keys]) => [rename(section), keys.map(rename)])),
  bullets: Object.fromEntries(Object.entries(bullets).map(([itemKey, rows]) => [rename(itemKey), rows])),
});
