import "server-only";

import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { ApplicationStatus } from "@/generated/prisma/enums";
import {
  coverageBand,
  extractedSchema,
  matchSchema,
  matchScore,
  type Extracted,
  type Match,
} from "@/lib/application-data";
import { lockForTransaction } from "@/lib/db-lock";
import { companyKey } from "@/lib/dedupe";
import { LEAD_RETENTION_DAYS, leadDay } from "@/lib/leads";
import { prisma } from "@/lib/prisma";
import { firstProfileId } from "@/lib/profiles";
import { publicProfileId } from "@/lib/public-resume/profile";
import { loadSettings } from "@/lib/settings-data";

type Db = PrismaClient | Prisma.TransactionClient;

const DAY_MS = 86_400_000;
/** Serializes Lead folding so concurrent same-company requests fold into one row. */
const LEAD_FOLD_LOCK = 621746014;

export type RecordLeadInput = {
  postingText: string;
  extracted: Extracted;
  extractedWith: string | null;
  match: Match | null;
  matchedWith: string | null;
};

export type LeadMatchSummary = {
  band: string;
  hit: number;
  total: number;
};

export type LeadRow = {
  id: string;
  company: string;
  role: string;
  title: string;
  location: string;
  mode: string;
  salary: string;
  postingText: string;
  matchSummary: LeadMatchSummary | null;
  requests: number;
  seenAt: Date | null;
  applicationId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type ConvertLeadResult =
  | { ok: true; applicationId: string; created: boolean }
  | { ok: false; reason: "not-found" };

/**
 * Records a Visitor's tailoring request as a Lead (#20, ADR-0010).
 * Stores only posting details, match, and timestamps — never Visitor IP, name,
 * email, or request headers. Requests for the same normalized company on the
 * same UTC day fold into one unconverted Lead, incrementing `requests` and
 * resetting `seenAt`. Already-converted Leads are never overwritten.
 */
export async function recordLead(
  input: RecordLeadInput,
  now: Date = new Date(),
  db: PrismaClient = prisma,
) {
  const company = input.extracted.company?.trim() ?? "";
  const key = companyKey(company);
  const day = leadDay(now);
  const extracted = extractedSchema.parse(input.extracted);
  const match = input.match ? matchSchema.parse(input.match) : null;
  const data = {
    company,
    companyKey: key,
    day,
    role: extracted.role?.trim() ?? "",
    title: extracted.title?.trim() ?? "",
    location: extracted.location?.trim() ?? "",
    mode: extracted.mode?.trim() ?? "",
    salary: extracted.salary?.trim() ?? "",
    postingText: input.postingText,
    extracted,
    extractedWith: input.extractedWith,
    match: match ?? Prisma.DbNull,
    matchedWith: input.matchedWith,
    updatedAt: now,
  };

  return db.$transaction(async (tx) => {
    await lockForTransaction(tx, LEAD_FOLD_LOCK);
    if (key !== "") {
      const existing = await tx.lead.findFirst({
        where: { companyKey: key, day, applicationId: null },
        orderBy: { updatedAt: "desc" },
        select: { id: true },
      });
      if (existing) {
        return tx.lead.update({
          where: { id: existing.id },
          data: {
            ...data,
            requests: { increment: 1 },
            seenAt: null,
          },
        });
      }
    }

    return tx.lead.create({
      data: {
        ...data,
        requests: 1,
        seenAt: null,
        createdAt: now,
      },
    });
  });
}

function summarizeMatch(raw: unknown): LeadMatchSummary | null {
  const parsed = matchSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { hit, total } = matchScore(parsed.data);
  if (total === 0) return null;
  return { band: coverageBand(parsed.data), hit, total };
}

/** Lists all Leads newest-updated first with parsed match summaries. */
export async function listLeads(db: Db = prisma): Promise<LeadRow[]> {
  const rows = await db.lead.findMany({
    orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
    select: {
      id: true,
      company: true,
      role: true,
      title: true,
      location: true,
      mode: true,
      salary: true,
      postingText: true,
      match: true,
      requests: true,
      seenAt: true,
      applicationId: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  return rows.map(({ match, ...row }) => ({
    ...row,
    matchSummary: summarizeMatch(match),
  }));
}

/** Counts unseen Leads for the sidebar and dashboard badges. */
export async function countUnseenLeads(db: Db = prisma): Promise<number> {
  return db.lead.count({ where: { seenAt: null } });
}

/** Marks the specified Leads (or all unseen Leads) as seen. */
export async function markLeadsSeen(ids?: string[], now: Date = new Date(), db: Db = prisma): Promise<number> {
  if (ids && ids.length === 0) return 0;
  const where = ids ? { id: { in: ids }, seenAt: null } : { seenAt: null };
  const { count } = await db.lead.updateMany({ where, data: { seenAt: now } });
  return count;
}

/**
 * Turns a Lead into a Draft Application on the Public profile (falling back to
 * the first profile), reusing the posting text, extracted data and match that
 * were already computed — zero AI calls. Transactional and idempotent.
 */
export async function convertLeadToApplication(
  leadId: string,
  db: PrismaClient = prisma,
): Promise<ConvertLeadResult> {
  const settings = await loadSettings(db);
  return db.$transaction(async (tx) => {
    const lead = await tx.lead.findUnique({ where: { id: leadId } });
    if (!lead) return { ok: false, reason: "not-found" };
    if (lead.applicationId) return { ok: true, applicationId: lead.applicationId, created: false };

    const profileId = (await publicProfileId(settings, tx)) ?? (await firstProfileId(tx));
    const parsedExtracted = extractedSchema.safeParse(lead.extracted);
    const parsedMatch = matchSchema.safeParse(lead.match);
    const extracted = parsedExtracted.success ? parsedExtracted.data : Prisma.DbNull;
    const match = parsedMatch.success ? parsedMatch.data : Prisma.DbNull;
    const deadline =
      parsedExtracted.success && parsedExtracted.data.deadline
        ? new Date(`${parsedExtracted.data.deadline}T00:00:00Z`)
        : null;
    const title =
      lead.title ||
      (lead.role && lead.company ? `${lead.role} · ${lead.company}` : lead.role || lead.company || "Untitled application");
    const language = settings.docLanguage ?? (parsedExtracted.success ? parsedExtracted.data.language : null) ?? "English";

    const application = await tx.application.create({
      data: {
        profileId,
        status: ApplicationStatus.DRAFT,
        title,
        company: lead.company,
        role: lead.role,
        location: lead.location,
        mode: lead.mode,
        salary: lead.salary,
        deadline,
        postingText: lead.postingText,
        extracted,
        extractedWith: lead.extractedWith,
        match,
        matchedWith: lead.matchedWith,
        language,
        tone: settings.defaultTone,
      },
      select: { id: true },
    });

    const claimed = await tx.lead.updateMany({
      where: { id: leadId, applicationId: null },
      data: { applicationId: application.id, seenAt: lead.seenAt ?? new Date() },
    });
    if (claimed.count === 0) {
      await tx.application.delete({ where: { id: application.id } });
      const latest = await tx.lead.findUniqueOrThrow({ where: { id: leadId }, select: { applicationId: true } });
      return { ok: true, applicationId: latest.applicationId!, created: false };
    }

    return { ok: true, applicationId: application.id, created: true };
  });
}

/** Deletes a single Lead without deleting any Application it was converted into. Returns how many rows went (0 or 1). */
export async function deleteLead(leadId: string, db: Db = prisma): Promise<number> {
  const { count } = await db.lead.deleteMany({ where: { id: leadId } });
  return count;
}

/** Deletes Leads older than `LEAD_RETENTION_DAYS` (180 days). Returns how many went. */
export async function pruneExpiredLeads(now: Date = new Date(), db: Db = prisma): Promise<number> {
  const cutoff = new Date(now.getTime() - LEAD_RETENTION_DAYS * DAY_MS);
  const { count } = await db.lead.deleteMany({ where: { createdAt: { lt: cutoff } } });
  return count;
}
