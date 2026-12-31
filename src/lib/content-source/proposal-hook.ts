import "server-only";

import type { PortfolioEntryKind } from "@/generated/prisma/enums";
import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";

import { loadGitContext, slugOf, type GitContext } from "./proposals";
import { queueProposalPush } from "./proposal-job";
import { proposalsSuppressed } from "./suppress";

// Called by the watcher at the database client (public-resume/watch-writes.ts) after every write to
// what the Public profile's Portfolio content is made from (#24). Every way of editing goes through
// the client, so none needs to know about Proposed changes. What it does is small: it notes a new
// entry (the one thing that isn't visible from the rows afterwards, since an import or a restore
// makes rows too) and asks for a background push, which works out what differs and sends it.

/** The models whose rows are Portfolio content, and what kind of file each is. */
const ENTRY_KINDS: Record<string, PortfolioEntryKind> = {
  Skill: "TECHNOLOGY",
  Experience: "EXPERIENCE",
  Project: "PROJECT",
  Education: "EDUCATION",
  CustomItem: "ACHIEVEMENT",
};

/** A write to one of PROPOSAL_MODELS, and when it was made. */
export type ProposalWrite = { model: string; operation: string; args: unknown; result: unknown; profileId?: string; at: number };

type Row = { id?: unknown; profileId?: unknown; sectionId?: unknown; name?: unknown; createdAt?: unknown };

const asRows = ({ operation, args, result, at }: ProposalWrite): Row[] => {
  if (operation === "create" || operation === "createManyAndReturn") return Array.isArray(result) ? (result as Row[]) : [result as Row];
  if (operation === "upsert") {
    // An upsert that found its row is an edit; one that made it is an addition.
    const row = result as Row;
    const made = row.createdAt instanceof Date && at - row.createdAt.getTime() < 5000;
    return made ? [row] : [];
  }
  if (operation === "createMany") {
    const data = (args as { data?: Row | Row[] } | undefined)?.data;
    // Without ids, there's no way to tell afterwards which rows these were.
    return (Array.isArray(data) ? data : data ? [data] : []).filter((row) => typeof row.id === "string");
  }
  return [];
};

/** Whether a new item of a custom section belongs to the synced Achievements section. */
async function inAchievements(context: GitContext, sectionId: string): Promise<boolean> {
  const section = await prisma.customSection.findUnique({ where: { id: sectionId }, select: { profileId: true, items: { select: { id: true } } } });
  if (!section || section.profileId !== context.profileId) return false;
  const known = await prisma.portfolioEntry.count({
    where: { profileId: context.profileId, kind: "ACHIEVEMENT", entryId: { in: section.items.map((item) => item.id) } },
  });
  return known > 0;
}

/** Notes a new entry of the Public profile as an added Proposed change, with a path until it has a name to give it one. */
async function noteAddition(context: GitContext, kind: PortfolioEntryKind, row: Row): Promise<void> {
  if (typeof row.id !== "string") return;
  if (kind === "ACHIEVEMENT") {
    if (typeof row.sectionId !== "string" || !(await inAchievements(context, row.sectionId))) return;
  } else if (row.profileId !== context.profileId) return;
  const where = { profileId_kind_entryId: { profileId: context.profileId, kind, entryId: row.id } };
  if (await prisma.portfolioEntry.findUnique({ where, select: { id: true } })) return;
  let meta: object = {};
  if (kind === "TECHNOLOGY") {
    // The slug the technology's file will be named by, which the files that list it use from the start.
    const taken = new Set(
      (await prisma.portfolioEntry.findMany({ where: { profileId: context.profileId, kind: "TECHNOLOGY" }, select: { meta: true } })).map(
        (entry) => (entry.meta as { slug?: string } | null)?.slug,
      ),
    );
    const base = slugOf(String(row.name ?? "")) || "technology";
    let slug = base;
    for (let suffix = 2; taken.has(slug); suffix += 1) slug = `${base}-${suffix}`;
    meta = { slug };
  }
  await prisma.portfolioEntry.create({
    data: { profileId: context.profileId, kind, entryId: row.id, path: `pending/${row.id}`, proposal: "ADDED", meta },
  });
}

/**
 * Called after a write to one of PROPOSAL_MODELS, or with all of a transaction's. Does nothing while Git mode is off, for writes made
 * inside `withoutProposals` (a sync, an import of the whole account), or for another profile than the
 * Public profile; otherwise it notes what was added and queues the push, and never makes the write fail.
 */
export async function onProposalWrites(writes: ProposalWrite[]): Promise<void> {
  if (proposalsSuppressed()) return;
  const context = await loadGitContext(prisma);
  if (!context) return;
  const relevant = writes.filter((write) => !write.profileId || write.profileId === context.profileId);
  if (relevant.length === 0) return;
  for (const write of relevant) {
    const kind = ENTRY_KINDS[write.model];
    if (!kind) continue;
    for (const row of asRows(write)) {
      await noteAddition(context, kind, row).catch((error: unknown) => logServerError("Noting an added entry as a Proposed change", error));
    }
  }
  await queueProposalPush();
}
