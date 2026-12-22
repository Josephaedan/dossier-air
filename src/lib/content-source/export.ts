import "server-only";

import type { PortfolioEntry, PrismaClient, Prisma } from "@/generated/prisma/client";
import { PortfolioEntryKind } from "@/generated/prisma/enums";
import { prisma as defaultPrisma } from "@/lib/prisma";

import type { ContentFile } from "./adapter";
import {
  keepOriginalBody,
  parsePortfolioFiles,
  serializeAchievement,
  serializeEducation,
  serializeExperience,
  serializeProject,
  serializeTechnology,
  type ContentKind,
  type EntryMeta,
  type TechMeta,
} from "./format";

type Db = PrismaClient | Prisma.TransactionClient;

const normalizeKey = (value: string) => value.trim().toLowerCase();

export const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

export const KIND_FOLDER: Record<PortfolioEntryKind, Exclude<ContentKind, never>> = {
  EXPERIENCE: "experience",
  PROJECT: "projects",
  EDUCATION: "education",
  ACHIEVEMENT: "achievements",
  TECHNOLOGY: "technologies",
};

/** An entry's file as the rows say it should read now; `content` is null when its row has been deleted. */
export type SerializedEntry = {
  entry: PortfolioEntry;
  /** The file to write: the original's body kept when the bullets or notes are unchanged. */
  content: string | null;
  /** The same without the original's body: what an edit is compared with, since a sync stores it the same way. */
  normalized: string | null;
  /** Nothing to name it by yet (a new entry still being filled in): it can't be written as a file. */
  blank: boolean;
  /** A short name for the pull request's description, e.g. "Senior Engineer at Acme". */
  label: string;
  /** What a new entry's file is named after, e.g. "Acme Senior Engineer". */
  fileName: string;
};

/** The technologies a file lists, in the order it lists them. */
const orderTechRefs = (refs: string[], order?: string[]) => {
  const rank = new Map((order ?? []).map((value, index) => [normalizeKey(value), index]));
  return refs.toSorted((a, b) => {
    const ra = rank.get(normalizeKey(a)) ?? Number.MAX_SAFE_INTEGER;
    const rb = rank.get(normalizeKey(b)) ?? Number.MAX_SAFE_INTEGER;
    return ra - rb || a.localeCompare(b);
  });
};

const joinLabel = (...parts: string[]) => parts.map((part) => part.trim()).filter(Boolean).join(" at ");

/**
 * Serializes every Portfolio-tracked entry of a profile from its rows, in the documented
 * format, preserving original file paths, free-text date formats, technology
 * subtitles/links and extra frontmatter/JSON keys for lossless round trips.
 */
export async function serializeTrackedEntries(profileId: string, db: Db = defaultPrisma): Promise<SerializedEntry[]> {
  const entries = await db.portfolioEntry.findMany({ where: { profileId }, orderBy: { path: "asc" } });

  const [skills, experiences, projects, educations, customItems] = await Promise.all([
    db.skill.findMany({ where: { profileId } }),
    db.experience.findMany({ where: { profileId }, include: { skills: { include: { skill: true } } } }),
    db.project.findMany({ where: { profileId }, include: { skills: { include: { skill: true } } } }),
    db.education.findMany({ where: { profileId } }),
    db.customItem.findMany({ where: { section: { profileId } } }),
  ]);

  const skillById = new Map(skills.map((item) => [item.id, item]));
  const expById = new Map(experiences.map((item) => [item.id, item]));
  const projById = new Map(projects.map((item) => [item.id, item]));
  const eduById = new Map(educations.map((item) => [item.id, item]));
  const itemById = new Map(customItems.map((item) => [item.id, item]));

  const slugBySkillId = new Map<string, string>();
  for (const entry of entries) {
    if (entry.kind === PortfolioEntryKind.TECHNOLOGY) {
      const meta = asObject(entry.meta) as TechMeta;
      if (meta.slug) slugBySkillId.set(entry.entryId, meta.slug);
    }
  }

  const techRef = (skill: { id: string; name: string }) => slugBySkillId.get(skill.id) ?? skill.name.toLowerCase();

  const gone = (entry: PortfolioEntry): SerializedEntry => ({ entry, content: null, normalized: null, blank: false, label: "", fileName: "" });
  const done = (entry: PortfolioEntry, normalized: string, blank: boolean, label: string, fileName = label): SerializedEntry => ({
    entry,
    normalized,
    content: keepOriginalBody(normalized, entry.original, KIND_FOLDER[entry.kind]),
    blank,
    label,
    fileName,
  });

  const result: SerializedEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === PortfolioEntryKind.TECHNOLOGY) {
      const skill = skillById.get(entry.entryId);
      if (!skill) {
        result.push(gone(entry));
        continue;
      }
      result.push(done(entry, serializeTechnology({ name: skill.name, group: skill.group }, asObject(entry.meta) as TechMeta), !skill.name.trim(), skill.name));
    } else if (entry.kind === PortfolioEntryKind.EXPERIENCE) {
      const exp = expById.get(entry.entryId);
      if (!exp) {
        result.push(gone(entry));
        continue;
      }
      const meta = asObject(entry.meta) as EntryMeta;
      const refs = orderTechRefs(exp.skills.map((link) => techRef(link.skill)), meta.techOrder);
      result.push(done(entry, serializeExperience(exp, refs, meta), !exp.role.trim() && !exp.company.trim(), joinLabel(exp.role, exp.company), `${exp.company} ${exp.role}`));
    } else if (entry.kind === PortfolioEntryKind.PROJECT) {
      const proj = projById.get(entry.entryId);
      if (!proj) {
        result.push(gone(entry));
        continue;
      }
      const meta = asObject(entry.meta) as EntryMeta;
      const refs = orderTechRefs(proj.skills.map((link) => techRef(link.skill)), meta.techOrder);
      result.push(done(entry, serializeProject(proj, refs, meta), !proj.name.trim(), proj.name));
    } else if (entry.kind === PortfolioEntryKind.EDUCATION) {
      const edu = eduById.get(entry.entryId);
      if (!edu) {
        result.push(gone(entry));
        continue;
      }
      result.push(done(entry, serializeEducation(edu, asObject(entry.meta) as EntryMeta), !edu.degree.trim() && !edu.school.trim(), joinLabel(edu.degree, edu.school), `${edu.school} ${edu.degree}`));
    } else if (entry.kind === PortfolioEntryKind.ACHIEVEMENT) {
      const item = itemById.get(entry.entryId);
      if (!item) {
        result.push(gone(entry));
        continue;
      }
      result.push(done(entry, serializeAchievement(item, asObject(entry.meta) as EntryMeta), !item.title.trim(), item.title));
    }
  }
  return result;
}

/** Serializes all Portfolio-tracked entries of a profile back into repository files. */
export async function exportPortfolioFiles(profileId: string, db: Db = defaultPrisma): Promise<ContentFile[]> {
  return (await serializeTrackedEntries(profileId, db))
    .filter((item): item is SerializedEntry & { content: string } => item.content !== null)
    .map(({ entry, content }) => ({ path: entry.path, sha: entry.sha || undefined, content }));
}

/**
 * For entries a sync stored before Proposed changes existed (they have the file's sha but not what it read as):
 * what each file's entry serializes to, worked out from the file the way the sync stores it. Only entries whose
 * file is unchanged since (same sha) are worked out, since only then are the rows it made still what it said,
 * plus whatever the Owner has edited since.
 */
export async function deriveLegacyBaselines(
  profileId: string,
  contentPath: string,
  files: readonly ContentFile[],
  db: Db = defaultPrisma,
): Promise<{ id: string; baseline: string; original: string }[]> {
  const legacy = await db.portfolioEntry.findMany({ where: { profileId, baseline: null, proposal: null, sha: { not: "" } } });
  const byPath = new Map(files.map((file) => [file.path, file]));
  const unchanged = legacy.filter((entry) => byPath.get(entry.path)?.sha === entry.sha);
  if (unchanged.length === 0) return [];
  const parsed = parsePortfolioFiles(
    unchanged.map((entry) => byPath.get(entry.path)!),
    { contentPath },
  );

  const [skills, entries] = await Promise.all([db.skill.findMany({ where: { profileId } }), db.portfolioEntry.findMany({ where: { profileId, kind: PortfolioEntryKind.TECHNOLOGY } })]);
  const slugOfEntry = (entry: PortfolioEntry) => (asObject(entry.meta) as TechMeta).slug;
  const slugBySkillId = new Map(entries.flatMap((entry) => (slugOfEntry(entry) ? [[entry.entryId, slugOfEntry(entry)!] as const] : [])));
  const refOf = (skill: { id: string; name: string }) => slugBySkillId.get(skill.id) ?? skill.name.toLowerCase();
  // As the sync links them: by name or by slug.
  const skillByRef = new Map<string, { id: string; name: string }>();
  for (const skill of skills) skillByRef.set(normalizeKey(skill.name), skill);
  for (const skill of skills) if (slugBySkillId.has(skill.id)) skillByRef.set(normalizeKey(slugBySkillId.get(skill.id)!), skill);
  const refsOf = (listed: string[]) => {
    const found = new Map<string, string>();
    for (const listedRef of listed) {
      const skill = skillByRef.get(normalizeKey(listedRef));
      if (skill) found.set(skill.id, refOf(skill));
    }
    return orderTechRefs([...found.values()], listed);
  };

  const normalizedByPath = new Map<string, string>();
  for (const tech of parsed.technologies) {
    const adopted = asObject(unchanged.find((entry) => entry.path === tech.path)?.meta).adopted === true;
    normalizedByPath.set(tech.path, serializeTechnology({ name: tech.name, group: tech.group }, { ...tech.meta, ...(adopted ? { adopted: true } : {}) }));
  }
  for (const exp of parsed.experience) {
    normalizedByPath.set(exp.path, serializeExperience(exp, refsOf(exp.technologies), { ...exp.meta, ...(exp.technologies.length > 0 ? { techOrder: exp.technologies } : {}) }));
  }
  for (const proj of parsed.projects) {
    normalizedByPath.set(proj.path, serializeProject(proj, refsOf(proj.technologies), { ...proj.meta, ...(proj.technologies.length > 0 ? { techOrder: proj.technologies } : {}) }));
  }
  for (const edu of parsed.education) normalizedByPath.set(edu.path, serializeEducation(edu, edu.meta));
  for (const ach of parsed.achievements) normalizedByPath.set(ach.path, serializeAchievement(ach, ach.meta));

  return unchanged.flatMap((entry) => {
    const baseline = normalizedByPath.get(entry.path);
    return baseline === undefined ? [] : [{ id: entry.id, baseline, original: byPath.get(entry.path)!.content }];
  });
}
