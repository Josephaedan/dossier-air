import "server-only";

import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { PortfolioEntryKind } from "@/generated/prisma/enums";
import { logServerError } from "@/lib/log";
import { prisma as defaultPrisma } from "@/lib/prisma";
import { firstProfileId } from "@/lib/profiles";
import { renderLatestResume } from "@/lib/public-resume/latest";
import type { SettingsData } from "@/lib/settings";
import { loadSettings, saveSettings } from "@/lib/settings-data";

import { ContentSourceError, type GitContentAdapter } from "./adapter";
import { asObject, serializeTrackedEntries } from "./export";
import { parsePortfolioFiles, type EntryMeta, type SkippedFile, type TechMeta } from "./format";
import { loadGitContext, reconcileInTransaction, settleInTransaction } from "./proposals";
import { withoutProposals } from "./suppress";

export { exportPortfolioFiles } from "./export";
export { loadGitHubContentAdapter } from "./load";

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
  changed: boolean;
  latestResumeRendered: boolean;
  warnings: string[];
  skippedFiles: SkippedFile[];
};

const ACHIEVEMENTS_SECTION_TITLE = "Achievements";

export const LATEST_RESUME_RENDER_WARNING = "Synced profile changes, but failed to re-render the Latest resume.";

/** Raised when the configured Public profile is missing or has been deleted (mapped to 409 by the sync route). */
export class MissingPublicProfileError extends ContentSourceError {
  constructor() {
    super("Choose a Public profile before syncing from portfolio.");
    this.name = "MissingPublicProfileError";
  }
}

const normalizeKey = (value: string) => value.trim().toLowerCase();

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .toSorted(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
}

const jsonEqual = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);

function fieldsEqual<T extends Record<string, unknown>>(existing: T, next: Partial<T>): boolean {
  return (Object.keys(next) as (keyof T)[]).every((key) => existing[key] === next[key]);
}

function sameIdSet(existingIds: readonly string[], nextIds: readonly string[]): boolean {
  if (existingIds.length !== nextIds.length) return false;
  const set = new Set(existingIds);
  return nextIds.every((id) => set.has(id));
}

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
 * - Re-renders the Latest resume synchronously after real changes while the
 *   Public resume is on (instead of waiting on `watchProfileWrites()`'s 5 s
 *   background queue) so callers like the GitHub Actions workflow get real
 *   confirmation that the stored PDF matches the newly synced profile.
 */
export function syncFromPortfolio(
  adapter: GitContentAdapter,
  options: { profileId?: string; db?: PrismaClient } = {},
): Promise<SyncResult> {
  // Its own writes are the content, never Proposed changes.
  return withoutProposals(() => runSync(adapter, options));
}

/** Whether a transaction lost to another write on the same rows (an edit made meanwhile) and may simply be run again. */
const lostToAnotherWrite = (error: unknown) => (error as { code?: string } | null)?.code === "P2034";

async function runSync(
  adapter: GitContentAdapter,
  options: { profileId?: string; db?: PrismaClient } = {},
): Promise<SyncResult> {
  const db = options.db ?? defaultPrisma;
  const settings = await loadSettings(db);
  const publicProfileId = await resolvePublicProfileId(settings, db);
  const profileId = options.profileId ?? publicProfileId;
  if (!profileId) {
    throw new MissingPublicProfileError();
  }

  // Proposed changes belong to the Public profile in Git mode. Whether its pull request has been merged or
  // closed is asked before the files are read, so a merge is always in what's read.
  const context = (await loadGitContext(db)) ?? undefined;
  const proposing = context !== undefined && context.profileId === profileId ? context : undefined;
  const round = proposing ? await db.contentProposal.findUnique({ where: { profileId } }) : null;
  const pullRequest =
    round?.prNumber != null ? await adapter.openOrUpdatePullRequest({ branch: round.branch, number: round.prNumber }) : null;
  const ended = pullRequest && pullRequest.state !== "open" ? { state: pullRequest.state, generation: round!.generation } : null;

  const files = await adapter.readContent();
  const parsed = parsePortfolioFiles(files, { contentPath: adapter.contentPath });

  let added = 0;
  let updated = 0;
  let removed = 0;
  const warnings = [...parsed.warnings];
  const skippedFiles: SkippedFile[] = [...parsed.skippedFiles];
  const seenPaths = new Set<string>(parsed.skippedPaths);
  const activeExpIds = new Set<string>();
  const activeProjIds = new Set<string>();
  /** Entries with a Proposed change: the content doesn't overwrite what the Owner has changed in them. */
  let proposed = new Set<string>();

  const recordSkip = (filePath: string, reason: string) => {
    warnings.push(`Skipped ${filePath}: ${reason}.`);
    skippedFiles.push({ path: filePath, reason });
    seenPaths.add(filePath);
  };

  const apply = async (tx: Prisma.TransactionClient) => {
    // Everything is read as the transaction began. An edit that lands on rows it goes on to write makes it lose
    // (see below) and run again, so an edit made meanwhile is never overwritten.
    added = 0;
    updated = 0;
    removed = 0;
    warnings.splice(0, warnings.length, ...parsed.warnings);
    skippedFiles.splice(0, skippedFiles.length, ...parsed.skippedFiles);
    seenPaths.clear();
    for (const path of parsed.skippedPaths) seenPaths.add(path);
    activeExpIds.clear();
    activeProjIds.clear();

    if (proposing) {
      // Edits not yet marked are marked now, so they count as Proposed changes and aren't overwritten.
      await reconcileInTransaction(tx, proposing);
      if (ended && round) await settleInTransaction(tx, proposing, round.id, ended);
    }
    const existingEntries = await tx.portfolioEntry.findMany({ where: { profileId } });
    proposed = new Set(existingEntries.filter((entry) => entry.proposal).map((entry) => entry.path));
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
      if (existing && proposed.has(tech.path)) {
        seenPaths.add(tech.path);
        claimedSkillIds.add(existing.entryId);
        skillLookup.set(normalizeKey(tech.slug), existing.entryId);
        continue;
      }
      const sort = tech.sort ?? index;
      const lowerName = normalizeKey(tech.name);
      let skillId: string;

      if (existing && existing.kind === PortfolioEntryKind.TECHNOLOGY) {
        const found = await tx.skill.findUnique({ where: { id: existing.entryId } });
        const wasAdopted = asObject(existing.meta).adopted === true;
        const conflictingId = skillIdByLowerName.get(lowerName);

        if (found) {
          if (conflictingId && conflictingId !== found.id) {
            recordSkip(tech.path, `skill name "${tech.name}" is already used by another entry`);
            continue;
          }
          const techMeta: TechMeta = { ...tech.meta, ...(wasAdopted ? { adopted: true } : {}) };
          const nextSha = tech.sha ?? "";
          const rowChanged = !fieldsEqual(found, { name: tech.name, group: tech.group, sort });
          const entryChanged = existing.entryId !== found.id || existing.sha !== nextSha || !jsonEqual(existing.meta, techMeta);
          skillIdByLowerName.delete(normalizeKey(found.name));
          if (rowChanged) {
            await tx.skill.update({
              where: { id: found.id },
              data: { name: tech.name, group: tech.group, sort },
            });
          }
          skillIdByLowerName.set(lowerName, found.id);
          skillId = found.id;
          if (entryChanged) {
            await tx.portfolioEntry.update({
              where: { id: existing.id },
              data: { entryId: skillId, meta: techMeta as object, sha: nextSha },
            });
          }
          if (rowChanged || entryChanged) updated += 1;
        } else if (conflictingId) {
          const otherEntry = existingTechEntryBySkillId.get(conflictingId);
          if (claimedSkillIds.has(conflictingId) || (otherEntry && otherEntry.path !== tech.path)) {
            recordSkip(tech.path, `duplicate technology name "${tech.name}"`);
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
            recordSkip(tech.path, `duplicate technology name "${tech.name}"`);
            if (!existing) seenPaths.delete(tech.path);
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
      if (existing && proposed.has(exp.path)) {
        activeExpIds.add(existing.entryId);
        continue;
      }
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
      const skillIds = resolveSkillIds(exp.technologies);
      const nextSha = exp.sha ?? "";
      let linksChanged = true;
      if (existing && existing.kind === PortfolioEntryKind.EXPERIENCE) {
        const found = await tx.experience.findUnique({
          where: { id: existing.entryId },
          include: { skills: { select: { skillId: true } } },
        });
        if (found) {
          const rowChanged = !fieldsEqual(found, data);
          linksChanged = !sameIdSet(
            found.skills.map((link) => link.skillId),
            skillIds,
          );
          const entryChanged = existing.entryId !== found.id || existing.sha !== nextSha || !jsonEqual(existing.meta, meta);
          if (rowChanged) {
            await tx.experience.update({ where: { id: found.id }, data });
          }
          entryId = found.id;
          if (entryChanged) {
            await tx.portfolioEntry.update({
              where: { id: existing.id },
              data: { entryId, meta: meta as object, sha: nextSha },
            });
          }
          if (rowChanged || linksChanged || entryChanged) updated += 1;
        } else {
          entryId = (await tx.experience.create({ data: { profileId, ...data } })).id;
          added += 1;
          await tx.portfolioEntry.update({
            where: { id: existing.id },
            data: { entryId, meta: meta as object, sha: nextSha },
          });
        }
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
            sha: nextSha,
          },
          update: { entryId, meta: meta as object, sha: nextSha },
        });
      }

      activeExpIds.add(entryId);
      if (linksChanged) {
        await tx.experienceSkill.deleteMany({ where: { experienceId: entryId } });
        if (skillIds.length > 0) {
          await tx.experienceSkill.createMany({
            data: skillIds.map((skillId) => ({ experienceId: entryId, skillId })),
            skipDuplicates: true,
          });
        }
      }
    }

    // 3. Projects
    for (const [index, proj] of parsed.projects.entries()) {
      seenPaths.add(proj.path);
      const existing = byPath.get(proj.path);
      if (existing && proposed.has(proj.path)) {
        activeProjIds.add(existing.entryId);
        continue;
      }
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
      const skillIds = resolveSkillIds(proj.technologies);
      const nextSha = proj.sha ?? "";
      let linksChanged = true;
      if (existing && existing.kind === PortfolioEntryKind.PROJECT) {
        const found = await tx.project.findUnique({
          where: { id: existing.entryId },
          include: { skills: { select: { skillId: true } } },
        });
        if (found) {
          const rowChanged = !fieldsEqual(found, data);
          linksChanged = !sameIdSet(
            found.skills.map((link) => link.skillId),
            skillIds,
          );
          const entryChanged = existing.entryId !== found.id || existing.sha !== nextSha || !jsonEqual(existing.meta, meta);
          if (rowChanged) {
            await tx.project.update({ where: { id: found.id }, data });
          }
          entryId = found.id;
          if (entryChanged) {
            await tx.portfolioEntry.update({
              where: { id: existing.id },
              data: { entryId, meta: meta as object, sha: nextSha },
            });
          }
          if (rowChanged || linksChanged || entryChanged) updated += 1;
        } else {
          entryId = (await tx.project.create({ data: { profileId, ...data } })).id;
          added += 1;
          await tx.portfolioEntry.update({
            where: { id: existing.id },
            data: { entryId, meta: meta as object, sha: nextSha },
          });
        }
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
            sha: nextSha,
          },
          update: { entryId, meta: meta as object, sha: nextSha },
        });
      }

      activeProjIds.add(entryId);
      if (linksChanged) {
        await tx.projectSkill.deleteMany({ where: { projectId: entryId } });
        if (skillIds.length > 0) {
          await tx.projectSkill.createMany({
            data: skillIds.map((skillId) => ({ projectId: entryId, skillId })),
            skipDuplicates: true,
          });
        }
      }
    }

    // 4. Education
    for (const [index, edu] of parsed.education.entries()) {
      seenPaths.add(edu.path);
      const existing = byPath.get(edu.path);
      if (existing && proposed.has(edu.path)) continue;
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

      const nextSha = edu.sha ?? "";
      if (existing && existing.kind === PortfolioEntryKind.EDUCATION) {
        const found = await tx.education.findUnique({ where: { id: existing.entryId } });
        let entryId: string;
        if (found) {
          const rowChanged = !fieldsEqual(found, data);
          const entryChanged = existing.entryId !== found.id || existing.sha !== nextSha || !jsonEqual(existing.meta, edu.meta);
          if (rowChanged) {
            await tx.education.update({ where: { id: found.id }, data });
          }
          entryId = found.id;
          if (entryChanged) {
            await tx.portfolioEntry.update({
              where: { id: existing.id },
              data: { entryId, meta: edu.meta as object, sha: nextSha },
            });
          }
          if (rowChanged || entryChanged) updated += 1;
        } else {
          entryId = (await tx.education.create({ data: { profileId, ...data } })).id;
          added += 1;
          await tx.portfolioEntry.update({
            where: { id: existing.id },
            data: { entryId, meta: edu.meta as object, sha: nextSha },
          });
        }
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
            sha: nextSha,
          },
          update: { entryId, meta: edu.meta as object, sha: nextSha },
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
          if (existing && proposed.has(ach.path)) continue;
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

          const nextSha = ach.sha ?? "";
          if (existing && existing.kind === PortfolioEntryKind.ACHIEVEMENT) {
            const found = await tx.customItem.findUnique({ where: { id: existing.entryId } });
            let entryId: string;
            if (found) {
              const rowChanged = found.sectionId !== section.id || !fieldsEqual(found, data);
              const entryChanged = existing.entryId !== found.id || existing.sha !== nextSha || !jsonEqual(existing.meta, ach.meta);
              if (rowChanged) {
                await tx.customItem.update({ where: { id: found.id }, data: { sectionId: section.id, ...data } });
              }
              entryId = found.id;
              if (entryChanged) {
                await tx.portfolioEntry.update({
                  where: { id: existing.id },
                  data: { entryId, meta: ach.meta as object, sha: nextSha },
                });
              }
              if (rowChanged || entryChanged) updated += 1;
            } else {
              entryId = (await tx.customItem.create({ data: { sectionId: section.id, ...data } })).id;
              added += 1;
              await tx.portfolioEntry.update({
                where: { id: existing.id },
                data: { entryId, meta: ach.meta as object, sha: nextSha },
              });
            }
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
                sha: nextSha,
              },
              update: { entryId, meta: ach.meta as object, sha: nextSha },
            });
          }
        }
      }
    }

    // 6. Remove entries whose files were deleted from the repository.
    // Delete non-technology entries first so stale links on deleted experiences
    // and projects don't keep an unused portfolio-created skill alive.
    // An entry added as a Proposed change has no file in the content yet.
    const stale = existingEntries.filter((entry) => !seenPaths.has(entry.path) && entry.proposal !== "ADDED");
    const staleTechnologies: typeof stale = [];
    const affectedAchievementSectionIds = new Set<string>();
    for (const entry of stale) {
      if (entry.kind === PortfolioEntryKind.EXPERIENCE) {
        await tx.experience.deleteMany({ where: { id: entry.entryId, profileId } });
      } else if (entry.kind === PortfolioEntryKind.PROJECT) {
        await tx.project.deleteMany({ where: { id: entry.entryId, profileId } });
      } else if (entry.kind === PortfolioEntryKind.EDUCATION) {
        await tx.education.deleteMany({ where: { id: entry.entryId, profileId } });
      } else if (entry.kind === PortfolioEntryKind.ACHIEVEMENT) {
        const item = await tx.customItem.findUnique({ where: { id: entry.entryId }, select: { sectionId: true } });
        if (item) affectedAchievementSectionIds.add(item.sectionId);
        await tx.customItem.deleteMany({ where: { id: entry.entryId } });
      } else if (entry.kind === PortfolioEntryKind.TECHNOLOGY) {
        staleTechnologies.push(entry);
        continue;
      }
      await tx.portfolioEntry.delete({ where: { id: entry.id } });
      removed += 1;
    }

    for (const sectionId of affectedAchievementSectionIds) {
      const remaining = await tx.customItem.count({ where: { sectionId } });
      if (remaining === 0) {
        await tx.customSection.deleteMany({ where: { id: sectionId, profileId } });
      }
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

    // 7. What each entry reads as now, to tell a later edit from the content (#24).
    const filesByPath = new Map(files.map((file) => [file.path, file]));
    for (const item of await serializeTrackedEntries(profileId, tx)) {
      const { entry } = item;
      const file = filesByPath.get(entry.path);
      if (item.normalized === null || !file || entry.proposal) continue;
      if (entry.baseline !== item.normalized || entry.original !== file.content) {
        await tx.portfolioEntry.update({ where: { id: entry.id }, data: { baseline: item.normalized, original: file.content } });
      }
    }
  };
  for (let attempt = 1; ; attempt += 1) {
    try {
      await db.$transaction(apply, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
      break;
    } catch (error) {
      if (attempt >= 3 || !lostToAnotherWrite(error)) throw error;
    }
  }

  const syncedAt = new Date().toISOString();
  await saveSettings({ contentSourceLastSyncedAt: syncedAt }, db);

  const changed = added + updated + removed > 0;
  let latestResumeRendered = false;
  if (changed && settings.publicResume && profileId === publicProfileId) {
    try {
      await renderLatestResume();
      latestResumeRendered = true;
    } catch (error) {
      logServerError("Rendering latest resume after portfolio sync", error);
      warnings.push(LATEST_RESUME_RENDER_WARNING);
    }
  }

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
    changed,
    latestResumeRendered,
    warnings,
    skippedFiles,
  };
}
