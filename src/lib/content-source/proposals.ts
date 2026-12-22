import "server-only";

import { createHash } from "node:crypto";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import type { PortfolioEntryKind, ProposedChange } from "@/generated/prisma/enums";
import { lockForTransaction } from "@/lib/db-lock";
import { logServerError } from "@/lib/log";
import { prisma as defaultPrisma } from "@/lib/prisma";
import { publicProfileId } from "@/lib/public-resume/profile";
import { settingsFromRows } from "@/lib/settings";

import { ContentSourceError, type ContentFile, type GitContentAdapter } from "./adapter";
import { asObject, deriveLegacyBaselines, KIND_FOLDER, serializeTrackedEntries, type SerializedEntry } from "./export";
import { normalizeContentPath } from "./github";

// Proposed changes (#24, ADR-0002). In Git mode an edit to the Public profile counts at
// once; it's a *Proposed change* for as long as the entry's file would read differently
// from what the last sync stored (`PortfolioEntry.baseline`). Marks are worked out from
// that difference, never recorded edit by edit, so any way of writing the rows (actions,
// bulk changes, the MCP connector) is covered, a sync's own writes can't be mistaken for
// edits (it stores the baseline it writes), and an edit put back as it was isn't one.
// The changes travel together on one rolling branch and pull request.

type Db = PrismaClient | Prisma.TransactionClient;

/** The one branch, and so the one pull request, that Proposed changes go back on. */
export const ROLLING_BRANCH = "dossier-air/proposed-changes";
/** Makes the transactions that mark entries and take the push lease wait for each other. */
export const PROPOSAL_LOCK = 621746501;
/** How long a push may hold the lease before another may take it: a push whose function was killed never lets go. */
const LEASE_MS = 5 * 60 * 1000;

const hashOf = (content: string) => createHash("sha1").update(content).digest("hex");

/** Where the Content source is a connected repository: the Public profile's id, and where its content lives. */
export type GitContext = { profileId: string; contentPath: string };

/** The Public profile's id and content path when Git mode is on and set up; null otherwise, when nothing here applies. */
export async function loadGitContext(db: Db = defaultPrisma): Promise<GitContext | null> {
  const rows = await db.setting.findMany({
    where: { key: { in: ["contentSource", "contentSourceRepo", "contentSourceTokenEnc", "contentSourcePath", "publicProfileId"] } },
  });
  const settings = settingsFromRows(rows);
  if (settings.contentSource !== "git" || !settings.contentSourceRepo || !settings.contentSourceTokenEnc) return null;
  const profileId = await publicProfileId(settings, db);
  return profileId ? { profileId, contentPath: settings.contentSourcePath ?? "content" } : null;
}

/** Where a new entry's file is until it has a name to give it one. */
const PENDING = "pending/";

/** A name as a file name: lower case letters, digits and dashes. */
export const slugOf = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");

/** The path for a new entry's file, named after it and not taken by another. */
function newPath(context: GitContext, item: SerializedEntry, taken: Set<string>): string {
  const folder = KIND_FOLDER[item.entry.kind];
  const base = normalizeContentPath(context.contentPath);
  const meta = asObject(item.entry.meta);
  const name = item.entry.kind === "TECHNOLOGY" && typeof meta.slug === "string" ? meta.slug : slugOf(item.fileName) || "entry";
  const extension = item.entry.kind === "TECHNOLOGY" ? "json" : "md";
  for (let suffix = 1; ; suffix += 1) {
    const file = suffix === 1 ? name : `${name}-${suffix}`;
    const path = `${base ? `${base}/` : ""}${folder}/${file}.${extension}`;
    if (!taken.has(path)) return path;
  }
}

/**
 * Marks entries whose file would now read differently from the content, and unmarks ones that no
 * longer do; a row that's gone is a deletion, and a new entry gets the path of its file once it has a
 * name. Call it in a transaction that holds the lock, or one that is the only writer.
 */
export async function reconcileInTransaction(tx: Prisma.TransactionClient, context: GitContext): Promise<SerializedEntry[]> {
  const found = await serializeTrackedEntries(context.profileId, tx);
  const taken = new Set(found.map((item) => item.entry.path));
  const items: SerializedEntry[] = [];
  for (const item of found) {
    const { entry } = item;
    let proposal = entry.proposal;
    let path = entry.path;
    let baseline = entry.baseline;
    let gone = false;
    if (item.normalized === null) {
      if (entry.proposal !== "ADDED") proposal = "DELETED";
      // Added and deleted again: nothing to take back unless it already went to the branch.
      else if (entry.pushedHash !== null && entry.pushedHash !== "deleted") proposal = "DELETED";
      else gone = true;
    } else if (entry.proposal === "ADDED") {
      if (entry.path.startsWith(PENDING) && !item.blank) path = newPath(context, item, taken);
    } else if (entry.baseline !== null) {
      proposal = item.normalized !== entry.baseline ? "EDITED" : null;
    } else if (!entry.sha) {
      // Never read from a file: it starts out as it is.
      baseline = item.normalized;
    }
    // An entry a sync made before Proposed changes existed has a file but no baseline: adopting what it reads as now
    // would take an edit for the content. Its baseline is worked out from its file (adoptLegacyBaselines) instead.
    if (!gone) items.push(item);
    if (!gone && proposal === entry.proposal && baseline === entry.baseline && path === entry.path) continue;
    taken.add(path);
    // Only if nothing else has touched the entry since it was read: a sync's write wins, and the next pass looks again.
    const where = { id: entry.id, updatedAt: entry.updatedAt };
    const { count } = gone ? await tx.portfolioEntry.deleteMany({ where }) : await tx.portfolioEntry.updateMany({ where, data: { proposal, baseline, path } });
    if (count > 0) {
      entry.proposal = proposal;
      entry.baseline = baseline;
      entry.path = path;
    }
  }
  return items;
}

/** Entries synced before Proposed changes existed, or since forgotten: a file's sha, and no record of what it read as. */
const legacyWhere = (profileId: string) => ({ profileId, baseline: null, proposal: null, sha: { not: "" } });

/**
 * Gives entries a sync stored before Proposed changes existed the baseline their file implies, from the files as
 * they are now (an entry whose file has changed since is left; the sync that reads it takes it as the content).
 * Call it before reconciling, in a transaction that holds the lock or is the only writer.
 */
export async function adoptLegacyBaselines(tx: Prisma.TransactionClient, context: GitContext, files: readonly ContentFile[]): Promise<void> {
  for (const { id, baseline, original } of await deriveLegacyBaselines(context.profileId, context.contentPath, files, tx)) {
    await tx.portfolioEntry.updateMany({ where: { id, baseline: null }, data: { baseline, original } });
  }
}

/**
 * Ends the Proposed change of an entry whose file in the content already reads as it would be written: its
 * pull request was merged in the middle of a push (the commit went in with it), or someone made the same change
 * on GitHub. There's nothing to send, and the next round shouldn't open a pull request for it.
 */
export async function clearProposalsAlreadyInContent(tx: Prisma.TransactionClient, context: GitContext, files: readonly ContentFile[]): Promise<void> {
  const byPath = new Map(files.map((file) => [file.path, file.content]));
  for (const { entry, content, normalized } of await serializeTrackedEntries(context.profileId, tx)) {
    if ((entry.proposal !== "EDITED" && entry.proposal !== "ADDED") || content === null || normalized === null) continue;
    if (byPath.get(entry.path) !== content) continue;
    await tx.portfolioEntry.update({ where: { id: entry.id }, data: { proposal: null, pushedHash: null, baseline: normalized, original: content } });
  }
}

/**
 * Forgets every Proposed change and the pull request they were sent in, for when the repository is
 * disconnected or another is connected: what was proposed no longer belongs anywhere. Rows the Owner
 * added or changed stay in the profile; they just aren't proposed any more.
 */
export async function clearProposals(db: Db = defaultPrisma): Promise<void> {
  await db.contentProposal.deleteMany();
  await db.portfolioEntry.deleteMany({ where: { proposal: { in: ["ADDED", "DELETED"] } } });
  await db.portfolioEntry.updateMany({ where: { OR: [{ proposal: { not: null } }, { pushedHash: { not: null } }] }, data: { proposal: null, pushedHash: null, baseline: null } });
}

/** Works out the Public profile's Proposed changes now. Does nothing without Git mode. */
export async function reconcileProposals(db: PrismaClient = defaultPrisma): Promise<void> {
  const context = await loadGitContext(db);
  if (!context) return;
  await db.$transaction(async (tx) => {
    await lockForTransaction(tx, PROPOSAL_LOCK);
    await reconcileInTransaction(tx, context);
  });
}

export type ProposalView = {
  /** Entry id (of the Experience, Project, Education, CustomItem or Skill) to how it differs from the content. */
  marks: Record<string, ProposedChange>;
  counts: { added: number; edited: number; deleted: number };
  pullRequest: { number: number; url: string } | null;
  /** Why the last attempt to reach GitHub failed. */
  error: string | null;
};

/**
 * What an entry is as a Proposed change right now, from its rows: what the background job will record, worked out
 * here too so a page loaded straight after an edit shows it.
 */
function proposalOf({ entry, normalized }: SerializedEntry): ProposedChange | null {
  if (normalized === null) return entry.proposal === "ADDED" ? null : "DELETED";
  if (entry.proposal === "ADDED") return "ADDED";
  return entry.baseline !== null && normalized !== entry.baseline ? "EDITED" : null;
}

/** What the profile editor shows: null unless this is the Public profile in Git mode. */
export async function loadProposalView(profileId: string, db: Db = defaultPrisma): Promise<ProposalView | null> {
  const context = await loadGitContext(db);
  if (!context || context.profileId !== profileId) return null;
  const [items, round] = await Promise.all([serializeTrackedEntries(profileId, db), db.contentProposal.findUnique({ where: { profileId } })]);
  const view: ProposalView = {
    marks: {},
    counts: { added: 0, edited: 0, deleted: 0 },
    pullRequest: round?.prNumber && round.prUrl ? { number: round.prNumber, url: round.prUrl } : null,
    error: round?.error ?? null,
  };
  for (const item of items) {
    const proposal = proposalOf(item);
    if (!proposal || item.blank) continue;
    if (proposal === "EDITED") view.counts.edited += 1;
    else if (proposal === "ADDED") view.counts.added += 1;
    else view.counts.deleted += 1;
    view.marks[item.entry.entryId] = proposal;
  }
  return view;
}

/** Deletes the row an entry stands for. */
async function deleteRow(tx: Prisma.TransactionClient, profileId: string, entry: { kind: PortfolioEntryKind; entryId: string }): Promise<void> {
  if (entry.kind === "EXPERIENCE") await tx.experience.deleteMany({ where: { id: entry.entryId, profileId } });
  else if (entry.kind === "PROJECT") await tx.project.deleteMany({ where: { id: entry.entryId, profileId } });
  else if (entry.kind === "EDUCATION") await tx.education.deleteMany({ where: { id: entry.entryId, profileId } });
  else if (entry.kind === "ACHIEVEMENT") await tx.customItem.deleteMany({ where: { id: entry.entryId, section: { profileId } } });
  else await tx.skill.deleteMany({ where: { id: entry.entryId, profileId } });
}

/**
 * Ends the round of a pull request that has been merged or closed (the sync calls this, with the
 * state it asked GitHub for before it read the files). What was in the pull request is no longer a
 * Proposed change: merged, it's the content (the sync that follows takes the merged files);
 * closed, it's turned down, so edits, additions and deletions are undone (the sync that follows puts
 * the content back). What changed after the last push wasn't in the pull request, so it stays proposed
 * for the next round.
 */
export async function settleInTransaction(
  tx: Prisma.TransactionClient,
  context: GitContext,
  roundId: string,
  ended: { state: "merged" | "closed"; generation: number },
): Promise<void> {
  const round = await tx.contentProposal.findUnique({ where: { id: roundId } });
  // Settled already, by another sync.
  if (!round || round.generation !== ended.generation) return;
  for (const { entry, content } of await serializeTrackedEntries(context.profileId, tx)) {
    const sent =
      entry.proposal === "DELETED" ? entry.pushedHash === "deleted" : entry.proposal !== null && content !== null && entry.pushedHash === hashOf(content);
    if (!sent) {
      if (entry.pushedHash !== null) await tx.portfolioEntry.update({ where: { id: entry.id }, data: { pushedHash: null } });
      continue;
    }
    if (entry.proposal === "DELETED" || (ended.state === "closed" && entry.proposal === "ADDED")) {
      // Gone for good (merged), or put back by the sync (a deletion turned down), or never was (an addition turned down).
      if (entry.proposal === "ADDED") await deleteRow(tx, context.profileId, entry);
      await tx.portfolioEntry.delete({ where: { id: entry.id } });
    } else {
      await tx.portfolioEntry.update({ where: { id: entry.id }, data: { proposal: null, pushedHash: null } });
    }
  }
  await tx.contentProposal.update({
    where: { id: roundId },
    data: { generation: { increment: 1 }, prNumber: null, prUrl: null, committedAt: null, error: null },
  });
}

export type PushOutcome =
  | { status: "off" | "nothing" | "busy" }
  | { status: "pushed"; pullRequest: { number: number; url: string } }
  | { status: "failed"; error: string };

type Operation = { entryId: string; path: string; content: string | null; pushedHash: string | null };

const pullRequestTitle = "Proposed changes from Dossier Air";

/** The words of the pull request's description: what the changes are. */
function describe(items: readonly SerializedEntry[]): string {
  const lines = items
    .filter((item) => item.entry.proposal && !item.blank)
    .map((item) => `- ${item.entry.proposal === "ADDED" ? "Added" : item.entry.proposal === "DELETED" ? "Removed" : "Edited"}: ${item.label || item.entry.path}`);
  return [
    "Changes made in Dossier Air to the Portfolio content. They already count in Dossier Air (Visitors' resumes use them).",
    "Merge to keep them; close without merging to turn them down, and the next sync puts the content back.",
    "",
    ...lines,
  ].join("\n");
}

/** Takes the lease, after noticing the edits so far; "none" when there's nothing to send and no pull request to look after, "busy" when another push holds it. */
async function takeLease(db: PrismaClient, context: GitContext): Promise<"none" | "busy" | { id: string }> {
  return db.$transaction(async (tx) => {
    await lockForTransaction(tx, PROPOSAL_LOCK);
    await reconcileInTransaction(tx, context);
    let round = await tx.contentProposal.findUnique({ where: { profileId: context.profileId } });
    if (!round) {
      const outstanding = await tx.portfolioEntry.count({
        where: { profileId: context.profileId, OR: [{ proposal: { not: null } }, { pushedHash: { not: null } }, legacyWhere(context.profileId)] },
      });
      if (outstanding === 0) return "none";
      round = await tx.contentProposal.create({ data: { profileId: context.profileId, branch: ROLLING_BRANCH } });
    }
    if (round.lockedUntil && round.lockedUntil > new Date()) {
      // The one pushing will go round again once it has finished.
      await tx.contentProposal.update({ where: { id: round.id }, data: { rerun: true } });
      return "busy";
    }
    await tx.contentProposal.update({ where: { id: round.id }, data: { lockedUntil: new Date(Date.now() + LEASE_MS), rerun: false } });
    return { id: round.id };
  });
}

/** Lets go of the lease, or keeps it for another round when an edit asked for one meanwhile. */
async function endRound(db: PrismaClient, id: string): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await lockForTransaction(tx, PROPOSAL_LOCK);
    const round = await tx.contentProposal.findUnique({ where: { id } });
    if (!round) return false;
    if (round.rerun) {
      await tx.contentProposal.update({ where: { id }, data: { rerun: false, lockedUntil: new Date(Date.now() + LEASE_MS) } });
      return true;
    }
    // It got through, so an earlier failure is over, even if there was nothing to send.
    await tx.contentProposal.update({ where: { id }, data: { lockedUntil: null, error: null } });
    return false;
  });
}

/**
 * Sends the Public profile's Proposed changes to the repository: one commit on the rolling
 * branch with every file that differs from what's there, and the pull request opened (or
 * its description brought up to date). Safe to call at any time and from anywhere: one push
 * runs at a time (a lease, so no database transaction is held open while GitHub is
 * answering), and a call that finds one running asks it to go round again, so an edit made
 * meanwhile isn't left behind. A failure is kept on the round for the Owner to see; the
 * Proposed changes stay, and the next push sends everything still outstanding.
 */
export async function pushProposals(adapter: GitContentAdapter, db: PrismaClient = defaultPrisma): Promise<PushOutcome> {
  const context = await loadGitContext(db);
  if (!context) return { status: "off" };
  const lease = await takeLease(db, context);
  if (lease === "none") return { status: "nothing" };
  if (lease === "busy") return { status: "busy" };

  let outcome: PushOutcome = { status: "nothing" };
  try {
    for (let rounds = 1; ; rounds += 1) {
      const result = await pushRound(adapter, db, context, lease.id);
      // The pull request had ended: the sync has settled it, and what's still proposed goes in a new one.
      if (result === "settled" && rounds < 4) continue;
      // A later round that found nothing more to do doesn't take back what an earlier one did.
      if (result !== "settled" && (result.status !== "nothing" || outcome.status === "nothing")) outcome = result;
      if (!(await endRound(db, lease.id))) return outcome;
    }
  } catch (error) {
    const message = error instanceof ContentSourceError ? error.message : "Couldn't send the Proposed changes to GitHub. Try again.";
    if (!(error instanceof ContentSourceError)) logServerError("Sending Proposed changes", error);
    await db.contentProposal.updateMany({ where: { id: lease.id }, data: { error: message, lockedUntil: null, rerun: false } });
    return { status: "failed", error: message };
  }
}

async function pushRound(adapter: GitContentAdapter, db: PrismaClient, context: GitContext, id: string): Promise<PushOutcome | "settled"> {
  const before = await db.contentProposal.findUniqueOrThrow({ where: { id } });
  if (before.prNumber !== null) {
    const known = await adapter.openOrUpdatePullRequest({ branch: before.branch, number: before.prNumber });
    if (known.state !== "open") {
      // Merged or closed since: the sync is what ends a round, and reads the content again.
      const { syncFromPortfolio } = await import("./sync");
      await syncFromPortfolio(adapter, { db, profileId: context.profileId });
      return "settled";
    }
  }
  // Entries from before Proposed changes existed learn what they read as from their files, so an edit of one isn't taken for the content.
  const legacy = await db.portfolioEntry.count({ where: legacyWhere(context.profileId) });
  const files = legacy > 0 ? await adapter.readContent() : null;
  const planned = await db.$transaction(async (tx) => {
    await lockForTransaction(tx, PROPOSAL_LOCK);
    if (files) await adoptLegacyBaselines(tx, context, files);
    const items = await reconcileInTransaction(tx, context);
    const round = await tx.contentProposal.findUniqueOrThrow({ where: { id } });
    return { items, round };
  });
  const { items, round } = planned;

  const operations: Operation[] = [];
  for (const item of items) {
    const { entry } = item;
    if ((entry.proposal === "EDITED" || entry.proposal === "ADDED") && item.content !== null && !item.blank) {
      const hash = hashOf(item.content);
      if (hash !== entry.pushedHash) operations.push({ entryId: entry.id, path: entry.path, content: item.content, pushedHash: hash });
    } else if (entry.proposal === "DELETED" && item.content === null) {
      if (entry.pushedHash !== "deleted") operations.push({ entryId: entry.id, path: entry.path, content: null, pushedHash: "deleted" });
    } else if (!entry.proposal && entry.pushedHash !== null && entry.original !== null) {
      // Edited, sent, then put back: the branch gets the file as the content has it.
      operations.push({ entryId: entry.id, path: entry.path, content: entry.original, pushedHash: null });
    }
  }

  if (operations.length === 0 && round.prNumber !== null) return { status: "nothing" };
  if (operations.length === 0 && round.committedAt === null) return { status: "nothing" };

  if (operations.length > 0) {
    await adapter.writeContent(
      operations.flatMap((operation) => (operation.content === null ? [] : [{ path: operation.path, content: operation.content }])),
      {
        message: "Update portfolio content from Dossier Air",
        branch: round.branch,
        fresh: round.committedAt === null,
        remove: operations.filter((operation) => operation.content === null).map((operation) => operation.path),
      },
    );
  }
  const pull = await adapter.openOrUpdatePullRequest({
    branch: round.branch,
    number: round.prNumber ?? undefined,
    title: pullRequestTitle,
    body: describe(items),
  });
  if (pull.state !== "open") {
    // Merged or closed while this was being sent, after the check at the start: what was committed may or may not have
    // gone in with it, so none of it counts as sent. The sync settles the pull request and compares the content with the
    // edits; what the content doesn't have yet goes in a new pull request.
    const { syncFromPortfolio } = await import("./sync");
    await syncFromPortfolio(adapter, { db, profileId: context.profileId });
    return "settled";
  }

  await db.$transaction(async (tx) => {
    await lockForTransaction(tx, PROPOSAL_LOCK);
    // A merge or close since the round was read has started the next one: what was sent belongs to the old.
    const { count } = await tx.contentProposal.updateMany({
      where: { id, generation: round.generation },
      data: { prNumber: pull.number, prUrl: pull.url, committedAt: round.committedAt ?? new Date(), error: null },
    });
    if (count === 0) return;
    for (const operation of operations) {
      await tx.portfolioEntry.updateMany({ where: { id: operation.entryId }, data: { pushedHash: operation.pushedHash } });
    }
  });
  return { status: "pushed", pullRequest: { number: pull.number, url: pull.url } };
}
