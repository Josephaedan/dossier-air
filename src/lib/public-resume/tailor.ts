import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import { getAiProvider } from "@/lib/ai";
import { loadTaskOptions } from "@/lib/ai/task-options";
import { extractPosting, tailorResume } from "@/lib/ai/tasks";
import { MAX_POSTING_CHARACTERS } from "@/lib/ai/tasks/prompt-parts";
import { coverageBand, matchFromRequirements, matchScore, type Match } from "@/lib/application-data";
import { recordLead } from "@/lib/leads-data";
import { logServerError } from "@/lib/log";
import { printPublicTailoredPath } from "@/lib/pdf/pages";
import { renderPdf } from "@/lib/pdf/render";
import { resumeCertifications, resumeCustomSections, resumePublications } from "@/lib/profile";
import { loadProfile } from "@/lib/profile-data";
import { levelsProblem, loadProfileSettings } from "@/lib/profiles";
import { chooseForResume } from "@/lib/resume-choice";
import { withoutSectionsOff } from "@/lib/resume-sections";
import { loadPostingScorer, loadScoringProfile } from "@/lib/scoring";
import { loadSettings } from "@/lib/settings-data";
import { loadTheme } from "@/lib/theme-data";
import { BUILT_IN_THEMES } from "@/lib/themes";
import type { UsageSink } from "@/lib/usage";

import { recordVisitorUsage } from "./budget-data";
import { applyPublicFields } from "./fields";
import { publicProfileId } from "./profile";
import { deleteTailoredSnapshot, holdTailoredPdf, saveTailoredSnapshot } from "./tailored-pdf";

// Public tailoring pipeline (#16, ADR-0009): reuses Dossier's own extraction,
// scoring, selection, tailoring, fact-guard, and PDF rendering pipeline against
// the Public profile in one streamed request. Never writes a cover letter,
// never fetches URLs in the posting, and never creates an Owner Application.

/** Ordered progress steps emitted while tailoring a Visitor's resume. */
export const TAILOR_STEPS = [
  { step: "reading", label: "Reading the posting" },
  { step: "matching", label: "Matching against profile" },
  { step: "writing", label: "Writing tailored resume" },
  { step: "rendering", label: "Rendering PDF" },
] as const;

export type TailorProgress = (typeof TAILOR_STEPS)[number];

/** Error message when a pasted or extracted posting exceeds `MAX_POSTING_CHARACTERS`. */
export const POSTING_TOO_LARGE_MESSAGE = `Keep the job posting under ${MAX_POSTING_CHARACTERS.toLocaleString("en-US")} characters.`;

/** Request body accepted by `POST /api/public/tailor`. */
export const tailorRequestSchema = z.object({
  posting: z
    .string()
    .trim()
    .min(1, "Paste a job posting to tailor your resume.")
    .max(MAX_POSTING_CHARACTERS, POSTING_TOO_LARGE_MESSAGE),
});

export type MatchNote = {
  requirement: string;
  note: string | null;
  mustHave?: boolean;
};

export type MatchNotes = {
  band: string;
  hit: number;
  total: number;
  met: MatchNote[];
  gaps: MatchNote[];
};

export type UnverifiedNote = {
  label: string;
  facts: string[];
};

export type TailorPublicResult = {
  pdfUrl: string;
  matchNotes: MatchNotes;
  headline: string;
  summary: string;
  unverified: UnverifiedNote[];
};

/** Shapes Dossier's `Match` into Visitor-facing Match notes (requirements met and gaps). */
export function buildMatchNotes(match: Match): MatchNotes {
  const toNote = (item: Match["items"][number]): MatchNote => ({
    requirement: item.requirement,
    note: item.note,
    ...(item.mustHave !== undefined ? { mustHave: item.mustHave } : {}),
  });
  const { hit, total } = matchScore(match);
  return {
    band: coverageBand(match),
    hit,
    total,
    met: match.items.filter((item) => item.result !== "gap").map(toNote),
    gaps: match.items.filter((item) => item.result === "gap").map(toNote),
  };
}

/** Encodes a named Server-Sent Event frame. */
export function formatSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Tailors the Public profile to pasted posting text, streaming progress steps
 * through `onProgress`, rendering the PDF in the Base resume's theme with Public
 * fields applied, and returning Match notes and the PDF download URL.
 */
export async function tailorPublicResume({
  posting,
  origin,
  signal,
  onProgress,
  now,
}: {
  posting: string;
  origin: string;
  signal?: AbortSignal;
  onProgress: (event: TailorProgress) => void;
  now?: Date;
}): Promise<TailorPublicResult> {
  const abortSignal = signal ?? new AbortController().signal;
  const settings = await loadSettings();
  const profileId = await publicProfileId(settings);
  if (!profileId) throw new Error("The Public profile no longer exists.");
  const usageWrites: Promise<void>[] = [];
  const onUsage: UsageSink = (entry) => {
    usageWrites.push(recordVisitorUsage(entry, now));
  };

  try {
    const [fullProfile, own, provider, options] = await Promise.all([
      loadProfile(profileId),
      loadProfileSettings(profileId),
      getAiProvider(onUsage),
      loadTaskOptions(),
    ]);
    const theme = await loadTheme(own.baseThemeId);

    // Contact details hidden by Public fields, private facts, and references are never sent or printed.
    const publicProfile = { ...applyPublicFields(fullProfile, settings.publicFields), facts: [], references: [] };
    const withoutOff = withoutSectionsOff(publicProfile, own.resumeSections);
    // Strip items marked onResumes: false too, since the scorer otherwise includes them (#16).
    const forTailoring = {
      ...withoutOff,
      certifications: resumeCertifications(withoutOff.certifications),
      publications: resumePublications(withoutOff.publications),
      customSections: resumeCustomSections(withoutOff.customSections),
    };
    // Fact guard is always on for Visitors, even if the Owner turned strict mode off for private edits.
    const taskOptions = { ...options, strict: true, signal: abortSignal };

    // 1. Read the posting strictly as text — URLs are never fetched.
    onProgress(TAILOR_STEPS[0]);
    const { data: extracted, promptVersion: extractedWith } = await extractPosting(provider, { posting }, taskOptions);

    // 2. Match requirements against the Public profile using the existing scorer.
    onProgress(TAILOR_STEPS[1]);
    const waitingForLevels = await levelsProblem(profileId);
    let match: Match | null = null;
    let matchedWith: string | null = null;
    if (!waitingForLevels) {
      const [score, scoringProfile] = await Promise.all([
        loadPostingScorer(onUsage),
        loadScoringProfile(profileId, forTailoring),
      ]);
      const remote = /\b(remote|home ?office)\b/i.test(extracted.mode ?? "") ? true : null;
      const { data: fit, scoredWith } = await score(
        {
          title: extracted.title ?? extracted.role ?? "",
          company: extracted.company ?? "",
          place: extracted.location ?? "",
          remote,
          salary: extracted.salary ?? "",
          description: posting,
        },
        scoringProfile,
        abortSignal,
      );
      match = matchFromRequirements(fit.breakdown?.requirements ?? []);
      matchedWith = scoredWith;
    }

    // 3. Tailor the resume (never writes a cover letter; Headline stays untouched).
    onProgress(TAILOR_STEPS[2]);
    const choice = chooseForResume(
      forTailoring,
      { extracted, match, posting },
      { projects: own.projectsOnResume, items: own.sectionItemsOnResume },
    );
    const { data: units } = await tailorResume(
      provider,
      {
        profile: choice.profile,
        extracted,
        match,
        facts: [],
        posting,
        keepSkillOrder: own.skillOrder === "manual",
      },
      taskOptions,
    );
    const hideSummary = own.resumeSections.off.includes("summary");
    const summary = hideSummary ? "" : (units.find((unit) => unit.id === "summary")?.text ?? publicProfile.basics.summary);
    const unverified = units.flatMap((unit) =>
      unit.unverified?.length && !(hideSummary && unit.id === "summary")
        ? [{ label: unit.label, facts: unit.unverified }]
        : [],
    );

    // 4. Render the PDF in the Base resume's theme with Public fields applied, then remove the temp snapshot.
    abortSignal.throwIfAborted();
    onProgress(TAILOR_STEPS[3]);
    const id = randomUUID();
    await saveTailoredSnapshot(id, {
      profile: publicProfile,
      units,
      theme: theme ?? BUILT_IN_THEMES[0],
      paper: settings.paper,
      entrySkills: settings.entrySkills,
      sections: own.resumeSections,
      language: options.language ?? extracted.language ?? own.resumeLanguage,
    });
    let pdf: Uint8Array;
    try {
      pdf = await renderPdf(printPublicTailoredPath(id));
    } finally {
      await deleteTailoredSnapshot(id);
    }
    await holdTailoredPdf(id, pdf);

    // 5. Record a Lead with posting details and match only — never Visitor data (#20, ADR-0010).
    try {
      await recordLead({
        postingText: posting,
        extracted,
        extractedWith,
        match,
        matchedWith,
      });
    } catch (error) {
      logServerError("Saving Lead for tailored resume", error);
    }

    return {
      pdfUrl: `${origin}/api/public/tailor/${id}`,
      matchNotes: buildMatchNotes(match ?? matchFromRequirements([])),
      headline: publicProfile.basics.headline,
      summary,
      unverified,
    };
  } finally {
    await Promise.all(usageWrites);
  }
}
