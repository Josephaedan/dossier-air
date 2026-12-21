import "server-only";

import type { PrismaClient } from "@/generated/prisma/client";
import { PortfolioEntryKind } from "@/generated/prisma/enums";
import { prisma as defaultPrisma } from "@/lib/prisma";
import { firstProfileId } from "@/lib/profiles";
import type { SettingsData } from "@/lib/settings";
import { loadSettings, saveSettings } from "@/lib/settings-data";

import { ContentSourceError, type ContentFile, type GitContentAdapter } from "./adapter";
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

async function resolvePublicProfileId(settings: Pick<SettingsData, "publicProfileId">, db: PrismaClient): Promise<string | null> {
  if (settings.publicProfileId === null) return firstProfileId(db);
  const found = await db.profile.findUnique({ where: { id: settings.publicProfileId }, select: { id: true } });
  return found?.id ?? null;
}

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
  const parsed = parsePortfolioFiles(files, { contentPath: adapter.contentPath });

  const settings = await loadSettings(db);
  const profileId = options.profileId ?? (await resolvePublicProfileId(settings, db));
  if (!profileId) {
    throw new ContentSourceError("Choose a Public profile before syncing from portfolio.");
  }

  let added = 0;
  let updated = 0;
  let removed = 0;
  const warnings = [...parsed.warnings];
  const seenPaths = new Set<string>(parsed.skippedPaths);
  const activeExpIds = new Set<string>();
  const activeProjIds = new Set<string>();

  await db.$transaction(async (tx) => {
    const existingEntries = await tx.portfolioEntry.findMany({ where: { profileId } });
    const byPath = new Map(existingEntries.map((entry) => [entry.path, entry]));
    const existingTechEntryBySkillId = new Map(
      existingEntries
        .filter((entry) => entry.kind === PortfolioEntryKind.TECHNOLOGY)
        .map((entry) => [entry.entryId, entry]),
    );

    // Maps slug, filename, and lowercase name -> Skill.id for linking.
    const skillLookup = new Map<string, string>();
    const skillIdByLowerName = new Map<string, string>();
    const claimedSkillIds = new Set<string>();
    const existingSkills = await tx.skill.findMany({ where: { profileId } });
    for (const skill of existingSkills) {
      const lower = normalizeKey(skill.name);
      skillLookup.set(lower, skill.id);
      skillIdByLowerName.set(lower, skill.id);
    }

    // 1. Technologies -> Skills
    for (const [index, tech] of parsed.technologies.entries()) {
      const existing = byPath.get(tech.path);
      const sort = tech.sort ?? index;
      const lowerName = normalizeKey(tech.name);
      let skillId: string;

      if (existing && existing.kind === PortfolioEntryKind.TECHNOLOGY) {
        const found = await tx.skill.findUnique({ where: { id: existing.entryId } });
        const wasAdopted = asObject(existing.meta).adopted === true;
        const conflictingId = skillIdByLowerName.get(lowerName);

        if (found) {
          if (conflictingId && conflictingId !== found.id) {
            warnings.push(`Skipped ${tech.path}: skill name "${tech.name}" is already used by another entry.`);
            seenPaths.add(tech.path);
            continue;
          }
          skillIdByLowerName.delete(normalizeKey(found.name));
          await tx.skill.update({
            where: { id: found.id },
            data: { name: tech.name, group: tech.group, sort },
          });
          skillIdByLowerName.set(lowerName, found.id);
          skillId = found.id;
          updated += 1;
          const techMeta: TechMeta = { ...tech.meta, ...(wasAdopted ? { adopted: true } : {}) };
          await tx.portfolioEntry.update({
            where: { id: existing.id },
            data: { entryId: skillId, meta: techMeta as object, sha: tech.sha ?? "" },
          });
        } else if (conflictingId) {
          const otherEntry = existingTechEntryBySkillId.get(conflictingId);
          if (claimedSkillIds.has(conflictingId) || (otherEntry && otherEntry.path !== tech.path)) {
            warnings.push(`Skipped ${tech.path}: duplicate technology name "${tech.name}".`);
            seenPaths.add(tech.path);
            continue;
          }
          await tx.skill.update({ where: { id: conflictingId }, data: { group: tech.group, sort } });
          skillId = conflictingId;
          updated += 1;
          const techMeta: TechMeta = { ...tech.meta, adopted: true };
          existingTechEntryBySkillId.set(skillId, existing);
          await tx.portfolioEntry.update({
            where: { id: existing.id },
            data: { entryId: skillId, meta: techMeta as object, sha: tech.sha ?? "" },
          });
        } else {
          const created = await tx.skill.create({ data: { profileId, name: tech.name, group: tech.group, sort } });
          skillId = created.id;
          skillIdByLowerName.set(lowerName, skillId);
          added += 1;
          await tx.portfolioEntry.update({
            where: { id: existing.id },
            data: { entryId: skillId, meta: tech.meta as object, sha: tech.sha ?? "" },
          });
        }
      } else {
        const byNameId = skillIdByLowerName.get(lowerName);
        if (byNameId) {
          const otherEntry = existingTechEntryBySkillId.get(byNameId);
          if (claimedSkillIds.has(byNameId) || (otherEntry && otherEntry.path !== tech.path)) {
            warnings.push(`Skipped ${tech.path}: duplicate technology name "${tech.name}".`);
            if (existing) seenPaths.add(tech.path);
            continue;
          }
          await tx.skill.update({ where: { id: byNameId }, data: { group: tech.group, sort } });
          skillId = byNameId;
          updated += 1;
          const techMeta: TechMeta = { ...tech.meta, adopted: true };
          const savedEntry = await tx.portfolioEntry.upsert({
            where: { profileId_path: { profileId, path: tech.path } },
            create: {
              profileId,
              kind: PortfolioEntryKind.TECHNOLOGY,
              path: tech.path,
              entryId: skillId,
              meta: techMeta as object,
              sha: tech.sha ?? "",
            },
            update: { entryId: skillId, meta: techMeta as object, sha: tech.sha ?? "" },
          });
          existingTechEntryBySkillId.set(skillId, savedEntry);
        } else {
          const created = await tx.skill.create({ data: { profileId, name: tech.name, group: tech.group, sort } });
          skillId = created.id;
          skillIdByLowerName.set(lowerName, skillId);
          added += 1;
          const savedEntry = await tx.portfolioEntry.upsert({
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
          existingTechEntryBySkillId.set(skillId, savedEntry);
        }
      }

      seenPaths.add(tech.path);
      claimedSkillIds.add(skillId);
      skillLookup.set(normalizeKey(tech.slug), skillId);
      skillLookup.set(lowerName, skillId);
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

      activeExpIds.add(entryId);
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

      activeProjIds.add(entryId);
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
    const existingAchievementEntryIds = existingEntries
      .filter((entry) => entry.kind === PortfolioEntryKind.ACHIEVEMENT)
      .map((entry) => entry.entryId);
    if (parsed.achievements.length > 0 || existingAchievementEntryIds.length > 0) {
      let section =
        existingAchievementEntryIds.length > 0
          ? await tx.customSection.findFirst({
              where: {
                profileId,
                items: { some: { id: { in: existingAchievementEntryIds } } },
              },
            })
          : null;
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
    // Delete non-technology entries first so stale links on deleted experiences
    // and projects don't keep an unused portfolio-created skill alive.
    const stale = existingEntries.filter((entry) => !seenPaths.has(entry.path));
    const staleTechnologies: typeof stale = [];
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
        staleTechnologies.push(entry);
        continue;
      }
      await tx.portfolioEntry.delete({ where: { id: entry.id } });
      removed += 1;
    }

    for (const entry of staleTechnologies) {
      const wasAdopted = asObject(entry.meta).adopted === true;
      if (!wasAdopted) {
        const expLinks = await tx.experienceSkill.findMany({ where: { skillId: entry.entryId }, select: { experienceId: true } });
        const projLinks = await tx.projectSkill.findMany({ where: { skillId: entry.entryId }, select: { projectId: true } });
        const hasNonPortfolioLink =
          expLinks.some((link) => !activeExpIds.has(link.experienceId)) ||
          projLinks.some((link) => !activeProjIds.has(link.projectId));
        if (!hasNonPortfolioLink) {
          await tx.skill.deleteMany({ where: { id: entry.entryId, profileId } });
        }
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
    warnings,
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
