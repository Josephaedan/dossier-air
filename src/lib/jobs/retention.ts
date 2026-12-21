import "server-only";

import { JobStatus } from "@/generated/prisma/enums";
import { pruneExpiredLeads } from "@/lib/leads-data";
import { prisma } from "@/lib/prisma";
import { pruneStagedImports } from "@/lib/staged-imports";
import { loadSettings } from "@/lib/settings-data";

import { removeOldZips } from "./zip-pdfs";

// A finished job is only needed for a while: for a reload to find it again,
// for Undo on its toast, for a resume reading or a New application draft
// still waiting to be used. What it holds (a posting, a resume's text,
// drafts) is either in an application by then or was never used, so it's
// deleted once it's older than "Keep task data for" in Settings → Data and backups.
// The schedule endpoint runs the sweep (ADR-0003), every day whether or not
// nightly backups are on: it also removes imports staged for upload and never
// used (A9) a day after they were staged, and Leads older than 180 days (#20).

const HOUR_MS = 60 * 60 * 1000;
/** Deletes finished jobs older than the retention, zips nobody downloaded, staged imports a day old, expired postings pasted for Claude (#221) and Leads older than 180 days (#20); returns how many jobs went. */
export async function sweepFinishedJobs(now = new Date(), hours?: number): Promise<number> {
  const keep = hours ?? (await loadSettings()).jobRetentionHours;
  const cutoff = new Date(now.getTime() - keep * HOUR_MS);
  const { count } = await prisma.job.deleteMany({
    where: {
      status: { in: [JobStatus.DONE, JobStatus.FAILED] },
      OR: [{ finishedAt: { lt: cutoff } }, { finishedAt: null, updatedAt: { lt: cutoff } }],
    },
  });
  await removeOldZips(now);
  await pruneStagedImports(now);
  await prisma.claudePaste.deleteMany({ where: { expiresAt: { lte: now } } });
  await pruneExpiredLeads(now);
  return count;
}
