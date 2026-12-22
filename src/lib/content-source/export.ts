import "server-only";

import type { PortfolioEntry, PrismaClient, Prisma } from "@/generated/prisma/client";
import { PortfolioEntryKind } from "@/generated/prisma/enums";
import { prisma as defaultPrisma } from "@/lib/prisma";

import type { ContentFile } from "./adapter";
import {
  keepOriginalBody,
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
  const orderTechRefs = (refs: string[], order?: string[]) => {
    const rank = new Map((order ?? []).map((value, index) => [normalizeKey(value), index]));
    return refs.toSorted((a, b) => {
      const ra = rank.get(normalizeKey(a)) ?? Number.MAX_SAFE_INTEGER;
      const rb = rank.get(normalizeKey(b)) ?? Number.MAX_SAFE_INTEGER;
      return ra - rb || a.localeCompare(b);
    });
  };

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
