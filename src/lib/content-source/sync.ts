import "server-only";

import type { PrismaClient } from "@/generated/prisma/client";
import { PortfolioEntryKind } from "@/generated/prisma/enums";
import { prisma as defaultPrisma } from "@/lib/prisma";
import { publicProfileId } from "@/lib/public-resume/profile";
import { loadSettings, saveSettings } from "@/lib/settings-data";

import type { ContentFile, GitContentAdapter } from "./adapter";
import {
  parsePortfolioFiles,
  serializeAchievement,
  serializeEducation,
  serializeExperience,
  serializeProject,
  serializeTechnology,
  type EntryMeta,
  type TechMeta,
} from "./format";

export type SyncCounts = {
  experience: number;
  projects: number;
  education: number;
  achievements: number;
  technologies: number;
};

export type SyncResult = {
  syncedAt: string;
  counts: SyncCounts;
  added: number;
  updated: number;
  removed: number;
  warnings: string[];
};

const ACHIEVEMENTS_SECTION_TITLE = "Achievements";

const normalizeKey = (value: string) => value.trim().toLowerCase();

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/**
 * Imports Portfolio content from the adapter into the Public profile (#22).
 *
 * - Matches entries by repository file path (`PortfolioEntry.path`), so
 *   re-syncing updates in place instead of duplicating even after renames.
 * - Links technologies as skills to the experiences and projects that list them.
 * - Keeps original free-text dates, technology subtitles/links, and extra keys
 *   in `PortfolioEntry.meta` for lossless round-trip write-back.
 * - Never touches Headline, Summary, Basics, Languages, Certifications,
 *   Publications, References, Facts, or other CustomSections.
 */
export async function syncFromPortfolio(
  adapter: GitContentAdapter,
  options: { profileId?: string; db?: PrismaClient } = {},
): Promise<SyncResult> {
  const db = options.db ?? defaultPrisma;
  const files = await adapter.readContent();
  const parsed = parsePortfolioFiles(files);

  const settings = await loadSettings(db);
  const profileId = options.profileId ?? (await publicProfileId(settings));
  if (!profileId) {
    throw new Error("Choose a Public profile before syncing from portfolio.");
  }

  let added = 0;
  let updated = 0;
  let removed = 0;
  const seenPaths = new Set<string>();

  await db.$transaction(async (tx) => {
    const existingEntries = await tx.portfolioEntry.findMany({ where: { profileId } });
    const byPath = new Map(existingEntries.map((entry) => [entry.path, entry]));

    // Maps slug, filename, and lowercase name -> Skill.id for linking.
    const skillLookup = new Map<string, string>();
    const existingSkills = await tx.skill.findMany({ where: { profileId } });
    for (const skill of existingSkills) {
      skillLookup.set(normalizeKey(skill.name), skill.id);
    }

    // 1. Technologies -> Skills
    for (const [index, tech] of parsed.technologies.entries()) {
      seenPaths.add(tech.path);
      const existing = byPath.get(tech.path);
      const sort = tech.sort ?? index;
      let skillId: string;

      if (existing && existing.kind === PortfolioEntryKind.TECHNOLOGY) {
        const found = await tx.skill.findUnique({ where: { id: existing.entryId } });
        if (found) {
          await tx.skill.update({
            where: { id: found.id },
            data: { name: tech.name, group: tech.group, sort },
          });
          skillId = found.id;
          updated += 1;
        } else {
          const created = await tx.skill.create({ data: { profileId, name: tech.name, group: tech.group, sort } });
          skillId = created.id;
          added += 1;
        }
        await tx.portfolioEntry.update({
          where: { id: existing.id },
          data: { entryId: skillId, meta: tech.meta as object, sha: tech.sha ?? "" },
        });
      } else {
        const byName = await tx.skill.findUnique({ where: { profileId_name: { profileId, name: tech.name } } });
        if (byName) {
          await tx.skill.update({ where: { id: byName.id }, data: { group: tech.group, sort } });
          skillId = byName.id;
          updated += 1;
        } else {
          const created = await tx.skill.create({ data: { profileId, name: tech.name, group: tech.group, sort } });
          skillId = created.id;
          added += 1;
        }
        await tx.portfolioEntry.upsert({
          where: { profileId_path: { profileId, path: tech.path } },
          create: {
            profileId,
            kind: PortfolioEntryKind.TECHNOLOGY,
            path: tech.path,
            entryId: skillId,
            meta: tech.meta as object,
            sha: tech.sha ?? "",
          },
          update: { entryId: skillId, meta: tech.meta as object, sha: tech.sha ?? "" },
        });
      }

      skillLookup.set(normalizeKey(tech.slug), skillId);
      skillLookup.set(normalizeKey(tech.name), skillId);
    }

    const resolveSkillIds = (refs: readonly string[]): string[] => {
      const ids = new Set<string>();
      for (const ref of refs) {
        const id = skillLookup.get(normalizeKey(ref));
        if (id) ids.add(id);
      }
      return [...ids];
    };

    // 2. Experience
    for (const [index, exp] of parsed.experience.entries()) {
      seenPaths.add(exp.path);
      const existing = byPath.get(exp.path);
      const sort = exp.sort ?? index;
      const data = {
        role: exp.role,
        company: exp.company,
        location: exp.location,
        descriptor: exp.descriptor,
        volunteering: exp.volunteering,
        startYear: exp.startYear,
        startMonth: exp.startMonth,
        endYear: exp.endYear,
        endMonth: exp.endMonth,
        current: exp.current,
        bullets: exp.bullets,
        sort,
      };
      const meta: EntryMeta = {
        ...exp.meta,
        ...(exp.technologies.length > 0 ? { techOrder: exp.technologies } : {}),
      };

      let entryId: string;
      if (existing && existing.kind === PortfolioEntryKind.EXPERIENCE) {
        const found = await tx.experience.findUnique({ where: { id: existing.entryId } });
        if (found) {
          await tx.experience.update({ where: { id: found.id }, data });
          entryId = found.id;
          updated += 1;
        } else {
          entryId = (await tx.experience.create({ data: { profileId, ...data } })).id;
          added += 1;
        }
        await tx.portfolioEntry.update({
          where: { id: existing.id },
          data: { entryId, meta: meta as object, sha: exp.sha ?? "" },
        });
      } else {
        entryId = (await tx.experience.create({ data: { profileId, ...data } })).id;
        added += 1;
        await tx.portfolioEntry.upsert({
          where: { profileId_path: { profileId, path: exp.path } },
          create: {
            profileId,
            kind: PortfolioEntryKind.EXPERIENCE,
            path: exp.path,
            entryId,
            meta: meta as object,
            sha: exp.sha ?? "",
          },
          update: { entryId, meta: meta as object, sha: exp.sha ?? "" },
        });
      }

      const skillIds = resolveSkillIds(exp.technologies);
      await tx.experienceSkill.deleteMany({ where: { experienceId: entryId } });
      if (skillIds.length > 0) {
        await tx.experienceSkill.createMany({
          data: skillIds.map((skillId) => ({ experienceId: entryId, skillId })),
          skipDuplicates: true,
        });
      }
    }

    // 3. Projects
    for (const [index, proj] of parsed.projects.entries()) {
      seenPaths.add(proj.path);
      const existing = byPath.get(proj.path);
      const sort = proj.sort ?? index;
      const data = {
        name: proj.name,
        link: proj.link,
        startYear: proj.startYear,
        startMonth: proj.startMonth,
        endYear: proj.endYear,
        endMonth: proj.endMonth,
        current: proj.current,
        bullets: proj.bullets,
        sort,
      };

      const meta: EntryMeta = {
        ...proj.meta,
        ...(proj.technologies.length > 0 ? { techOrder: proj.technologies } : {}),
      };
      let entryId: string;
      if (existing && existing.kind === PortfolioEntryKind.PROJECT) {
        const found = await tx.project.findUnique({ where: { id: existing.entryId } });
        if (found) {
          await tx.project.update({ where: { id: found.id }, data });
          entryId = found.id;
          updated += 1;
        } else {
          entryId = (await tx.project.create({ data: { profileId, ...data } })).id;
          added += 1;
        }
        await tx.portfolioEntry.update({
          where: { id: existing.id },
          data: { entryId, meta: meta as object, sha: proj.sha ?? "" },
        });
      } else {
        entryId = (await tx.project.create({ data: { profileId, ...data } })).id;
        added += 1;
        await tx.portfolioEntry.upsert({
          where: { profileId_path: { profileId, path: proj.path } },
          create: {
            profileId,
            kind: PortfolioEntryKind.PROJECT,
            path: proj.path,
            entryId,
            meta: meta as object,
            sha: proj.sha ?? "",
          },
          update: { entryId, meta: meta as object, sha: proj.sha ?? "" },
        });
      }

      const skillIds = resolveSkillIds(proj.technologies);
      await tx.projectSkill.deleteMany({ where: { projectId: entryId } });
      if (skillIds.length > 0) {
        await tx.projectSkill.createMany({
          data: skillIds.map((skillId) => ({ projectId: entryId, skillId })),
          skipDuplicates: true,
        });
      }
    }

    // 4. Education
    for (const [index, edu] of parsed.education.entries()) {
      seenPaths.add(edu.path);
      const existing = byPath.get(edu.path);
      const sort = edu.sort ?? index;
      const data = {
        degree: edu.degree,
        school: edu.school,
        startYear: edu.startYear,
        startMonth: edu.startMonth,
        endYear: edu.endYear,
        endMonth: edu.endMonth,
        current: edu.current,
        notes: edu.notes,
        sort,
      };

      if (existing && existing.kind === PortfolioEntryKind.EDUCATION) {
        const found = await tx.education.findUnique({ where: { id: existing.entryId } });
        let entryId: string;
        if (found) {
          await tx.education.update({ where: { id: found.id }, data });
          entryId = found.id;
          updated += 1;
        } else {
          entryId = (await tx.education.create({ data: { profileId, ...data } })).id;
          added += 1;
        }
        await tx.portfolioEntry.update({
          where: { id: existing.id },
          data: { entryId, meta: edu.meta as object, sha: edu.sha ?? "" },
        });
      } else {
        const entryId = (await tx.education.create({ data: { profileId, ...data } })).id;
        added += 1;
        await tx.portfolioEntry.upsert({
          where: { profileId_path: { profileId, path: edu.path } },
          create: {
            profileId,
            kind: PortfolioEntryKind.EDUCATION,
            path: edu.path,
            entryId,
            meta: edu.meta as object,
            sha: edu.sha ?? "",
          },
          update: { entryId, meta: edu.meta as object, sha: edu.sha ?? "" },
        });
      }
    }

    // 5. Achievements -> CustomSection ("Achievements")
    if (parsed.achievements.length > 0 || existingEntries.some((entry) => entry.kind === PortfolioEntryKind.ACHIEVEMENT)) {
      let section = await tx.customSection.findFirst({ where: { profileId, title: ACHIEVEMENTS_SECTION_TITLE } });
      if (!section && parsed.achievements.length > 0) {
        section = await tx.customSection.create({
          data: {
            profileId,
            title: ACHIEVEMENTS_SECTION_TITLE,
            format: "ENTRIES",
            countsAs: "EXTRA_ACTIVITIES",
          },
        });
      }

      if (section) {
        for (const [index, ach] of parsed.achievements.entries()) {
          seenPaths.add(ach.path);
          const existing = byPath.get(ach.path);
          const sort = ach.sort ?? index;
          const data = {
            title: ach.title,
            subtitle: ach.subtitle,
            startYear: ach.startYear,
            startMonth: ach.startMonth,
            endYear: ach.endYear,
            endMonth: ach.endMonth,
            current: ach.current,
            details: ach.details,
            link: ach.link,
            onResumes: true,
            sort,
          };

          if (existing && existing.kind === PortfolioEntryKind.ACHIEVEMENT) {
            const found = await tx.customItem.findUnique({ where: { id: existing.entryId } });
            let entryId: string;
            if (found) {
              await tx.customItem.update({ where: { id: found.id }, data });
              entryId = found.id;
              updated += 1;
            } else {
              entryId = (await tx.customItem.create({ data: { sectionId: section.id, ...data } })).id;
              added += 1;
            }
            await tx.portfolioEntry.update({
              where: { id: existing.id },
              data: { entryId, meta: ach.meta as object, sha: ach.sha ?? "" },
            });
          } else {
            const entryId = (await tx.customItem.create({ data: { sectionId: section.id, ...data } })).id;
            added += 1;
            await tx.portfolioEntry.upsert({
              where: { profileId_path: { profileId, path: ach.path } },
              create: {
                profileId,
                kind: PortfolioEntryKind.ACHIEVEMENT,
                path: ach.path,
                entryId,
                meta: ach.meta as object,
                sha: ach.sha ?? "",
              },
              update: { entryId, meta: ach.meta as object, sha: ach.sha ?? "" },
            });
          }
        }
      }
    }

    // 6. Remove entries whose files were deleted from the repository.
    const stale = existingEntries.filter((entry) => !seenPaths.has(entry.path));
    for (const entry of stale) {
      if (entry.kind === PortfolioEntryKind.EXPERIENCE) {
        await tx.experience.deleteMany({ where: { id: entry.entryId, profileId } });
      } else if (entry.kind === PortfolioEntryKind.PROJECT) {
        await tx.project.deleteMany({ where: { id: entry.entryId, profileId } });
      } else if (entry.kind === PortfolioEntryKind.EDUCATION) {
        await tx.education.deleteMany({ where: { id: entry.entryId, profileId } });
      } else if (entry.kind === PortfolioEntryKind.ACHIEVEMENT) {
        await tx.customItem.deleteMany({ where: { id: entry.entryId } });
      } else if (entry.kind === PortfolioEntryKind.TECHNOLOGY) {
        await tx.skill.deleteMany({ where: { id: entry.entryId, profileId } });
      }
      await tx.portfolioEntry.delete({ where: { id: entry.id } });
      removed += 1;
    }
  });

  const syncedAt = new Date().toISOString();
  await saveSettings({ contentSourceLastSyncedAt: syncedAt }, db);

  return {
    syncedAt,
    counts: {
      experience: parsed.experience.length,
      projects: parsed.projects.length,
      education: parsed.education.length,
      achievements: parsed.achievements.length,
      technologies: parsed.technologies.length,
    },
    added,
    updated,
    removed,
    warnings: parsed.warnings,
  };
}

/**
 * Serializes all Portfolio-tracked entries of a profile back into repository
 * files, preserving original file paths, free-text date formats, technology
 * subtitles/links, and extra frontmatter/JSON keys for lossless round trips.
 */
export async function exportPortfolioFiles(profileId: string, db: PrismaClient = defaultPrisma): Promise<ContentFile[]> {
  const entries = await db.portfolioEntry.findMany({
    where: { profileId },
    orderBy: { path: "asc" },
  });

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

  const files: ContentFile[] = [];
  for (const entry of entries) {
    if (entry.kind === PortfolioEntryKind.TECHNOLOGY) {
      const skill = skillById.get(entry.entryId);
      if (!skill) continue;
      files.push({
        path: entry.path,
        sha: entry.sha || undefined,
        content: serializeTechnology({ name: skill.name, group: skill.group }, asObject(entry.meta) as TechMeta),
      });
    } else if (entry.kind === PortfolioEntryKind.EXPERIENCE) {
      const exp = expById.get(entry.entryId);
      if (!exp) continue;
      const meta = asObject(entry.meta) as EntryMeta;
      const refs = orderTechRefs(exp.skills.map((link) => techRef(link.skill)), meta.techOrder);
      files.push({
        path: entry.path,
        sha: entry.sha || undefined,
        content: serializeExperience(exp, refs, meta),
      });
    } else if (entry.kind === PortfolioEntryKind.PROJECT) {
      const proj = projById.get(entry.entryId);
      if (!proj) continue;
      const meta = asObject(entry.meta) as EntryMeta;
      const refs = orderTechRefs(proj.skills.map((link) => techRef(link.skill)), meta.techOrder);
      files.push({
        path: entry.path,
        sha: entry.sha || undefined,
        content: serializeProject(proj, refs, meta),
      });
    } else if (entry.kind === PortfolioEntryKind.EDUCATION) {
      const edu = eduById.get(entry.entryId);
      if (!edu) continue;
      files.push({
        path: entry.path,
        sha: entry.sha || undefined,
        content: serializeEducation(edu, asObject(entry.meta) as EntryMeta),
      });
    } else if (entry.kind === PortfolioEntryKind.ACHIEVEMENT) {
      const item = itemById.get(entry.entryId);
      if (!item) continue;
      files.push({
        path: entry.path,
        sha: entry.sha || undefined,
        content: serializeAchievement(item, asObject(entry.meta) as EntryMeta),
      });
    }
  }

  return files;
}
