import "server-only";

import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import { AgentCandidateStatus } from "@/generated/prisma/enums";
import { AiError } from "@/lib/ai/errors";
import { dayOf } from "@/lib/calendar-view";
import { configOf, credentialsFor, enabledPortals, loadJobSearchConfig, snapshotJobSearch, type JobSearchConfig } from "@/lib/job-search/config";
import { countryName } from "@/lib/job-search/countries";
import { JobSearchError } from "@/lib/job-search/errors";
import { leftOutLine } from "@/lib/job-search/employers";
import { postingKey, type FoundPosting, type JobSource, type SearchPortal } from "@/lib/job-search/search";
import { sourceCovers, sourceInfo } from "@/lib/job-search/sources";
import { startJob, type JobContext } from "@/lib/jobs/runner";
import { portalsOf, postingsOfSearch } from "@/lib/library";
import { logServerError } from "@/lib/log";
import type { EventData } from "@/lib/notifications/events";
import { emit } from "@/lib/notifications/notify";
import { runPortals } from "@/lib/posting-searches";
import { byBestFit, coverageOf, coversLine, passes } from "@/lib/posting-coverage";
import { saveScore } from "@/lib/posting-scores";
import { postingStates } from "@/lib/postings";
import { prisma } from "@/lib/prisma";
import { inBatches } from "@/lib/query-batches";
import { levelsProblem, listProfiles, profileIdOr, type LevelsProblem } from "@/lib/profiles";
import { breakdownOf, type PostingFit } from "@/lib/fit";
import { loadPostingScorer, loadScoringProfile, scoringProblem } from "@/lib/scoring";
import type { ScoringProfile } from "@/lib/scoring/questions";
import { loadSettings } from "@/lib/settings-data";
import { agentCoversOf, type AgentRun, type SettingsData, type AgentSearchRun } from "@/lib/settings";
import { lastKnownTimeZone } from "@/lib/time-zone";

import { attributeAgentCandidates } from "./attribution";
import { agentDedupeKey, candidateCoverage, candidateData, stringsOf, type SkipReason } from "./candidates";
import { agentDraftJob, draftJobKey } from "./draft";
import { isOpenRun, reconcileInterruptedRuns, recordRunEnd, recordSourceRequest, reserveRun, updateRun } from "./runs";
import { listAgentSearches } from "./searches";
import { withAgentScanLock } from "./scan-lock";
import { agentSearchSetupProblem, type SavedAgentSearch } from "./search";

// One run: collect every enabled recurring search, then fairly evaluate
// new postings under shared score/draft limits. It never sends anything.
// Adapted from avinashbatchala's fork of Dossier. Since E22-8 (#394) each
// search asks every portal switched on that covers its country, as a search
// in Positions does, and what it finds lands in the library, "Found by the
// agent".

export const agentScanResultSchema = z.object({
  /** Postings the source returned. */
  found: z.number().int().min(0),
  /** Of those, the ones not seen before. */
  fresh: z.number().int().min(0),
  scored: z.number().int().min(0),
  drafted: z.number().int().min(0),
  /** Found but seen before: saved, dismissed or applied for in Find jobs, or a candidate already. */
  skipped: z.number().int().min(0),
  /** What to tell the user. */
  message: z.string(),
  /** The run isn't finished: its next step is due, at the next call or at once (#11). */
  more: z.boolean(),
});
export type AgentScanResult = z.infer<typeof agentScanResultSchema>;

/** A run that ends here, with why: nothing more to do, so `more` is false. */
const stopped = (message: string): AgentScanResult => ({ found: 0, fresh: 0, scored: 0, drafted: 0, skipped: 0, message, more: false });

/** What a step says when the scan was cancelled before it finished: its run goes on at its next call. */
const STOPPED_EARLY = "The agent scan stopped early. It goes on at its next run.";

/** " 2 left out by your employer list." for a run's message (#236): they were dropped before scoring, so no AI call was spent on them. */
function employersNote(results: readonly { portals?: readonly { employers?: number }[] }[]): string {
  const line = leftOutLine(results.reduce((sum, result) => sum + (result.portals ?? []).reduce((count, portal) => count + (portal.employers ?? 0), 0), 0));
  return line ? ` ${line}.` : "";
}

/** Why the agent can't run at all, in words, or null when it's set up. */
export async function agentSetupProblem(): Promise<string | null> {
  const [searches, config] = await Promise.all([listAgentSearches(), loadJobSearchConfig()]);
  return setupProblemFor(searches, config);
}

/** "JSearch: The portal couldn't be reached.", unless the message names the portal already. */
const withName = (id: string, message: string) => (message.startsWith(sourceInfo(id).name) ? message : `${sourceInfo(id).name}: ${message}`);

/** Why a portal can't be asked (a key missing), or null. */
function portalProblem(config: JobSearchConfig, id: JobSource): string | null {
  try {
    credentialsFor(config, id);
    return null;
  } catch (error) {
    if (error instanceof JobSearchError) return error.message;
    throw error;
  }
}

/** The portals the agent asks: those switched on, with what they need saved. */
export function agentPortals(config: JobSearchConfig): JobSource[] {
  return enabledPortals(config).filter((id) => portalProblem(config, id) === null);
}

/** Each enabled search with the portals it goes to: the agent's that cover its country. */
export function agentPlan(searches: readonly SavedAgentSearch[], config: JobSearchConfig): { search: SavedAgentSearch; portals: JobSource[] }[] {
  const portals = agentPortals(config);
  return searches.filter((search) => search.enabled).map((search) => ({ search, portals: portals.filter((id) => sourceCovers(id, search.query.country)) }));
}

/** The requests a run sends, one per search and portal, by portal: what the daily budget counts. */
export const planSlots = (plan: ReturnType<typeof agentPlan>): JobSource[] => plan.flatMap((entry) => entry.portals);

/** The requests the next run would send, for the budget. */
export async function agentSlots(): Promise<JobSource[]> {
  const [searches, config] = await Promise.all([listAgentSearches(), loadJobSearchConfig()]);
  return planSlots(agentPlan(searches, config));
}

async function setupProblemFor(searches: readonly SavedAgentSearch[], config: JobSearchConfig): Promise<string | null> {
  const searchProblem = agentSearchSetupProblem(searches);
  if (searchProblem) return searchProblem;
  // Scoring is what a run does; drafts ask the AI provider when there are any.
  const scoring = await scoringProblem();
  if (scoring) return scoring;
  const enabled = enabledPortals(config);
  if (enabled.length === 0) return "Switch on a portal in Settings → Job search first.";
  if (agentPortals(config).length === 0) return portalProblem(config, enabled[0]);
  const plan = agentPlan(searches, config);
  if (planSlots(plan).length === 0) {
    const countries = [...new Set(plan.map((entry) => countryName(entry.search.query.country)))].join(", ");
    return `None of the portals switched on for the job agent lists jobs in ${countries}. Switch on one that does in Settings → Job search.`;
  }
  return null;
}

/** The postings from a page that are new to the agent: not saved, dismissed, applied for or in the Archive, and not a candidate already. */
async function newPostings(postings: readonly FoundPosting[]): Promise<FoundPosting[]> {
  const states = await postingStates(postings);
  const unseen = postings.filter((posting) => {
    const state = states.get(postingKey(posting));
    return !state?.saved && !state?.dismissed && !state?.applicationId && !state?.archived;
  });
  const keys = unseen.map(agentDedupeKey);
  // A posting a run skipped (E32-5) isn't seen yet: a later run can still score it.
  const known = await inBatches(unseen, (batch) =>
    prisma.agentCandidate.findMany({
      where: { skipReason: null, OR: [...batch.map(({ source, externalId }) => ({ source, externalId })), { dedupeKey: { in: batch.map(agentDedupeKey) } }] },
      select: { source: true, externalId: true, dedupeKey: true },
    }),
  );
  const seen = new Set(known.flatMap((candidate) => [postingKey(candidate), candidate.dedupeKey]));
  // The same job twice in one page counts once too.
  return unseen.filter((posting, index) => {
    const fresh = !seen.has(postingKey(posting)) && !seen.has(keys[index]);
    seen.add(keys[index]);
    return fresh;
  });
}

const newestFirst = (a: FoundPosting, b: FoundPosting) => (b.postedAt ? Date.parse(b.postedAt) : 0) - (a.postedAt ? Date.parse(a.postedAt) : 0);

/**
 * Runs the job agent one step at a time (#11). A step is one search, the
 * start of scoring, one batch of at most AGENT_SCORE_BATCH postings the AI
 * scores, or the finish. Each step reads what the database says is left
 * and writes its result before it returns, so a call that ends early, or
 * is late, skipped or doubled, costs nothing but the step in progress. It
 * never sends anything.
 */
export async function runAgentStep({ manual }: { manual: boolean }, context: JobContext, now = new Date()): Promise<AgentScanResult> {
  const startedAt = Date.now();
  const requestNow = () => new Date(now.getTime() + Date.now() - startedAt);
  const result = await withAgentScanLock(async (signal) => {
    await reconcileInterruptedRuns(now);
    return advance(manual, { ...context, signal: AbortSignal.any([context.signal, signal]) }, now, requestNow);
  });
  return result ?? stopped("An agent scan is already running.");
}

/** Every step of a run, one after another: what a run that can't wait for its schedule does. */
export async function runAgentScan({ manual }: { manual: boolean }, context: JobContext, now = new Date()): Promise<Omit<AgentScanResult, "more">> {
  let result = await runAgentStep({ manual }, context, now);
  while (result.more && !context.signal.aborted) result = await runAgentStep({ manual }, context, now);
  return { found: result.found, fresh: result.fresh, scored: result.scored, drafted: result.drafted, skipped: result.skipped, message: result.message };
}

/** Postings the AI scores in one step, so a step finishes within the function's duration (#11). */
export const AGENT_SCORE_BATCH = 5;

/** How many requests a plan's searches reserved before the given one: where its own slots start. */
const countSlotsBefore = (plan: readonly { portals: readonly string[] }[]) => plan.reduce((sum, entry) => sum + entry.portals.length, 0);

/** The agent's searches, in the order of a run's plan; a search since deleted is undefined. */
async function searchesOf(plan: readonly { searchId: string }[]): Promise<(SavedAgentSearch | undefined)[]> {
  const all = await listAgentSearches();
  return plan.map((entry) => all.find((search) => search.id === entry.searchId));
}

/** Each search's posting search, as the run recorded it: its postings, or none. */
async function pagesOf(results: readonly AgentSearchRun[]): Promise<FoundPosting[][]> {
  return Promise.all(results.map((result) => (result.postingSearchId ? postingsOfSearch(result.postingSearchId) : Promise.resolve([]))));
}

/** What a step counted, and whether the run has more steps to take. */
const counts = ({ found, fresh, scored, drafted, message, more }: Omit<AgentScanResult, "skipped">): AgentScanResult => ({
  found,
  fresh,
  scored,
  drafted,
  skipped: found - fresh,
  message,
  more,
});

/** Where a run's step stands: starts it when none is open, else takes its next step. */
async function advance(manual: boolean, context: JobContext, now: Date, requestNow: () => Date): Promise<AgentScanResult> {
  const settings = await loadSettings();
  const open = settings.agentRuns.find(isOpenRun);
  if (!open) return startRun(manual, context, settings, now, requestNow);
  if (!settings.agentEnabled && !manual) return stopped("The job agent is off.");
  if (context.signal.aborted) return stopped(STOPPED_EARLY);
  return takeStep(open.at, context, settings, requestNow);
}

/** Admits a new run (the same checks as before, once per run), then takes its first step. */
async function startRun(manual: boolean, context: JobContext, settings: SettingsData, now: Date, requestNow: () => Date): Promise<AgentScanResult> {
  if (!settings.agentEnabled && !manual) return stopped("The job agent is off.");
  // Two scheduler checks can queue work before either starts (and the local
  // AI runner may serialize those jobs). Recheck the day under scan ownership.
  if (!manual) {
    const timeZone = await lastKnownTimeZone();
    if (settings.agentRuns.some((run) => dayOf(new Date(run.at), timeZone) === dayOf(now, timeZone))) return stopped("The agent already ran today.");
  }
  // One snapshot of the job search, taken once: validated here and searched with by every step of
  // the run, so a change in Settings applies to the next run, not to slots already admitted (#11).
  const [allSearches, search] = await Promise.all([listAgentSearches(), snapshotJobSearch()]);
  const config = configOf(search);
  const setup = await setupProblemFor(allSearches, config);
  if (setup) return stopped(setup);
  const plan = agentPlan(allSearches, config);
  const run = await reserveRun(
    now,
    manual,
    planSlots(plan),
    await lastKnownTimeZone(),
    plan.map((entry) => ({ searchId: entry.search.id, portals: entry.portals })),
    search,
  );
  if (typeof run === "string") return stopped(run);
  return takeStep(run.at, context, settings, requestNow);
}

/** Takes the next step of the open run at `at`, reading what's left from its record. */
async function takeStep(at: string, context: JobContext, settings: SettingsData, requestNow: () => Date): Promise<AgentScanResult> {
  const run = (await loadSettings()).agentRuns.find((entry) => entry.at === at);
  if (!run || !isOpenRun(run)) return stopped("The agent scan was interrupted. Try again.");
  const searched = run.searches?.length ?? 0;
  if (searched < run.plan!.length) return searchStep(run, searched, configOf(run.search!), context, requestNow);
  if (!run.scoring) return startScoring(run);
  return scoreStep(run, context, settings);
}

/** The portal answers a search step has had: a final one, so a step resumed after a cut-off doesn't ask again (#11). */
const FINAL_ANSWERS = new Set(["done", "failed", "skipped"]);

/** Records which portals of a search step have answered, in the run's record, as each one does. */
async function recordAnswers(at: string, postingSearchId: string, portals: readonly SearchPortal[]): Promise<void> {
  const answered = portals.filter((portal) => FINAL_ANSWERS.has(portal.status)).map((portal) => portal.id);
  await updateRun(at, (current) =>
    current.pendingSearch?.id === postingSearchId
      ? { ...current, pendingSearch: { id: postingSearchId, answered: [...new Set([...current.pendingSearch.answered, ...answered])] } }
      : current,
  );
}

/**
 * One search of the plan: its portals asked, its postings kept, and the run's record written before
 * the next step. A step cut off part-way resumes with the portals that haven't answered (#11).
 */
async function searchStep(run: AgentRun, index: number, config: JobSearchConfig, context: JobContext, requestNow: () => Date): Promise<AgentScanResult> {
  const plan = run.plan!;
  const entry = plan[index];
  const [search] = await searchesOf([entry]);
  if (!search) {
    const result: AgentSearchRun = { searchId: entry.searchId, searchName: "Deleted search", found: 0, fresh: 0, error: "This search was deleted before the run reached it.", portals: [] };
    await updateRun(run.at, (current) => ({ ...current, searches: [...(current.searches ?? []), result] }));
    return counts({ found: 0, fresh: 0, scored: 0, drafted: 0, message: "Skipped a search that was deleted.", more: true });
  }
  await context.step(plan.length === 1 ? "Searching for new postings" : `Searching ${search.name}`);
  if (context.signal.aborted) return stopped(STOPPED_EARLY);
  const portals = entry.portals as JobSource[];
  // Kept as a search, so what it finds is in Positions, "Found by the agent · <name>" (E22-8).
  const country = countryName(search.query.country);
  const skipped = (id: JobSource, message: string): SearchPortal => ({ id, status: "skipped", found: 0, next: null, message });
  // A search step begun and not finished (the run was cut off) reuses its posting search and its answers.
  let pending = run.pendingSearch;
  if (!pending) {
    const asked: SearchPortal[] = [
      ...portals.map((id): SearchPortal => ({ id, status: "waiting", found: 0, next: null, message: null })),
      ...enabledPortals(config).filter((id) => !portals.includes(id)).map((id) => skipped(id, sourceCovers(id, search.query.country) ? (portalProblem(config, id) ?? "") : `${sourceInfo(id).name} doesn't cover ${country}.`)),
    ];
    const kept = await prisma.postingSearch.create({ data: { query: search.query, portals: asked, found: 0, agentSearchId: search.id, agentSearchName: search.name }, select: { id: true } });
    const begun = { id: kept.id, answered: [] };
    pending = begun;
    await updateRun(run.at, (current) => ({ ...current, pendingSearch: begun }));
  }
  const { id: postingSearchId, answered: answeredBefore } = pending;
  // Only the portals that haven't answered are asked. Each request counts before it's sent, failed ones too.
  const remaining = portals.filter((id) => !answeredBefore.includes(id));
  const offset = countSlotsBefore(plan.slice(0, index));
  for (const id of remaining) await recordSourceRequest(run, offset + portals.indexOf(id), requestNow());
  // First page only, the portals four at a time.
  if (remaining.length > 0) await runPortals(postingSearchId, remaining, { signal: context.signal, config, onChange: (answers) => recordAnswers(run.at, postingSearchId, answers) });
  if (context.signal.aborted) return stopped(STOPPED_EARLY);
  const answered = portalsOf((await prisma.postingSearch.findUniqueOrThrow({ where: { id: postingSearchId }, select: { portals: true } })).portals);
  const postings = await postingsOfSearch(postingSearchId);
  const failed = answered.filter((portal) => portals.includes(portal.id as JobSource) && (portal.status === "failed" || portal.status === "skipped"));
  const result: AgentSearchRun = {
    searchId: search.id,
    searchName: search.name,
    found: postings.length,
    fresh: 0,
    error:
      portals.length === 0
        ? `None of the portals the agent uses lists jobs in ${country}.`
        : failed.length > 0
          ? failed.map((portal) => withName(portal.id, portal.message ?? "It didn't answer.")).join(" ")
          : null,
    postingSearchId,
    portals: answered.map(({ id, status, found, message, employers }) => ({ id, status, found, message, ...(employers ? { employers } : {}) })),
  };
  // Pass one links already-kept, non-dismissed candidates before dedupe removes them from evaluation.
  await attributeAgentCandidates(search, postings);
  await updateRun(run.at, (current) => ({ ...current, pendingSearch: undefined, searches: [...(current.searches ?? []), result] }));
  return counts({ found: postings.length, fresh: 0, scored: 0, drafted: 0, message: `Searched ${search.name}.`, more: true });
}

/** Each posting's profile: that of the first search that found it (E24-6), or every profile (E25-5). */
function profilesOf(freshPages: readonly (readonly FoundPosting[])[], searches: readonly (SavedAgentSearch | undefined)[]) {
  const profiles = new Map<string, string | null | "all">();
  freshPages.forEach((page, index) => {
    for (const posting of page) if (!profiles.has(postingKey(posting))) profiles.set(postingKey(posting), searches[index]?.allProfiles ? "all" : (searches[index]?.profileId ?? null));
  });
  return (posting: FoundPosting) => profiles.get(postingKey(posting)) ?? null;
}

/** What a run's postings are once every search is done: the new ones, in the order they're scored (E16-3). */
async function orderedPostings(run: AgentRun) {
  const scoring = run.scoring!;
  const pages = await pagesOf(run.searches ?? []);
  const freshPages = pages.map((page, index) => {
    const keys = new Set(scoring.freshKeys[index] ?? []);
    return page.filter((posting) => keys.has(postingKey(posting)));
  });
  const profileOf = profilesOf(freshPages, await searchesOf(run.plan!));
  return { pages, freshPages, ordered: roundRobinPostings(freshPages), profileOf };
}

/**
 * Which profiles each posting is scored against (E24-3, E24-6, E25-5), and
 * the profile whose levels aren't chosen yet, if one is why postings wait.
 */
async function targetsFor(postings: readonly FoundPosting[], profileOf: (posting: FoundPosting) => string | null | "all") {
  const all = await listProfiles();
  const levelsWait = new Map<string, LevelsProblem | null>();
  for (const { id } of all) levelsWait.set(id, await levelsProblem(id));
  const asked = new Map<string | null | "all", string[]>();
  for (const posting of postings) {
    const wanted = profileOf(posting);
    if (!asked.has(wanted)) asked.set(wanted, wanted === "all" ? all.map((profile) => profile.id) : [await profileIdOr(wanted)]);
  }
  const targetsOf = (posting: FoundPosting) => (asked.get(profileOf(posting)) ?? []).filter((id) => !levelsWait.get(id));
  const blockedId = postings.flatMap((posting) => (targetsOf(posting).length === 0 ? (asked.get(profileOf(posting)) ?? []) : [])).find((id) => levelsWait.get(id));
  const waiting = blockedId ? levelsWait.get(blockedId) : null;
  return { targetsOf, blocked: waiting ? { name: waiting.name, message: waiting.message } : null };
}

/** Once every search is done: what's new to the agent, skipping what the user already has, and where scoring starts. */
async function startScoring(run: AgentRun): Promise<AgentScanResult> {
  const pages = await pagesOf(run.searches ?? []);
  const freshPages: FoundPosting[][] = [];
  for (const page of pages) freshPages.push(await newPostings(page));
  // What the user already had in Positions waits under Skipped (E32-5), saying why.
  await skipKnown(pages.flat());
  const profileOf = profilesOf(freshPages, await searchesOf(run.plan!));
  const { blocked } = await targetsFor(freshPages.flat(), profileOf);
  const freshKeys = freshPages.map((page) => page.map(postingKey));
  const fresh = freshPages.reduce((sum, page) => sum + page.length, 0);
  const found = pages.reduce((sum, page) => sum + page.length, 0);
  await updateRun(run.at, (current) => ({
    ...current,
    searches: (current.searches ?? []).map((result, index) => ({ ...result, fresh: freshPages[index]?.length ?? 0 })),
    scoring: {
      cursor: 0,
      scored: 0,
      queued: 0,
      spent: 0,
      kept: [],
      freshKeys,
      problem: blocked ? `${blocked.message} Choose them in Profile → Jobs it's for.` : null,
      blocked,
    },
  }));
  return counts({ found, fresh, scored: 0, drafted: 0, message: "Choosing the postings to score.", more: true });
}

/**
 * One batch of scoring (E16-3, E25-5): the next postings in the run's order,
 * until AGENT_SCORE_BATCH of them have needed the AI. Scores within
 * agentMaxScores; past it, a posting is kept in the library unscored (E32-5).
 * No source calls. A posting scored before keeps its score and costs nothing.
 */
async function scoreStep(run: AgentRun, context: JobContext, settings: SettingsData): Promise<AgentScanResult> {
  const { ordered, profileOf } = await orderedPostings(run);
  const start = run.scoring!;
  if (start.cursor >= ordered.length) return finishRun(run, context, settings);
  const { targetsOf } = await targetsFor(ordered, profileOf);
  const fresh = new Set((await newPostings(ordered.slice(start.cursor))).map(postingKey));
  const scoreKeyOf = (posting: Pick<FoundPosting, "source" | "externalId">, profileId: string) => `${postingKey(posting)}|${profileId}`;
  const rest = ordered.slice(start.cursor).filter((posting) => fresh.has(postingKey(posting)) && targetsOf(posting).length > 0);
  // Scores kept before, per profile (E25-5): they cost nothing again.
  const known = new Map(
    (await inBatches(rest, (batch) => prisma.postingScore.findMany({ where: { OR: batch.map(({ source, externalId }) => ({ source, externalId })) } }))).map((row) => [
      scoreKeyOf(row, row.profileId),
      { data: { score: row.score, reasons: stringsOf(row.reasons), redFlags: stringsOf(row.redFlags), breakdown: breakdownOf(row.breakdown) }, scoredWith: row.scoredWith },
    ]),
  );
  // What this batch will ask the AI about, named as the step is (the progress a run shows).
  const toScore = Math.min(AGENT_SCORE_BATCH, Math.max(0, settings.agentMaxScores - start.spent), rest.filter((posting) => targetsOf(posting).some((id) => !known.has(scoreKeyOf(posting, id)))).length);
  await context.step(`Scoring ${toScore} ${toScore === 1 ? "posting" : "postings"}`);
  const score = await loadPostingScorer();
  const loaded = new Map<string, ScoringProfile>();
  const profileData = async (id: string) => loaded.get(id) ?? loaded.set(id, await loadScoringProfile(id)).get(id)!;
  let { scored, queued, spent, problem } = start;
  const kept = [...start.kept];
  const covers = agentCoversOf(settings);
  let aiPostings = 0;
  let cursor = start.cursor;
  for (; cursor < ordered.length; cursor++) {
    if (context.signal.aborted) break;
    const posting = ordered[cursor];
    if (!fresh.has(postingKey(posting))) continue;
    const targets = targetsOf(posting);
    // Waits for its profile's levels: left for a later run, as before.
    if (targets.length === 0) continue;
    const needsAi = targets.some((id) => !known.has(scoreKeyOf(posting, id)));
    if (needsAi) {
      if (aiPostings >= AGENT_SCORE_BATCH) break;
      if (spent >= settings.agentMaxScores) {
        await skipCandidates([posting], "budget");
        continue;
      }
      spent += 1;
      aiPostings += 1;
    }
    try {
      // Each profile it's scored against; the candidate keeps the best.
      let best: { data: PostingFit; scoredWith: string } | null = null;
      for (const id of targets) {
        const answer = known.get(scoreKeyOf(posting, id)) ?? (await score(posting, await profileData(id), context.signal));
        if (context.signal.aborted) break;
        // Positions shows it too (#208).
        if (!known.has(scoreKeyOf(posting, id))) await saveScore(posting, answer.data, answer.scoredWith, id);
        // The best coverage (E32-2), as Best fit orders it.
        if (!best || byBestFit({ coverage: coverageOf(answer.data), at: 0 }, { coverage: coverageOf(best.data), at: 0 }) < 0) best = answer;
      }
      if (!best) continue;
      const { data } = best;
      // A source/model may finish after cancellation (notably a data wipe).
      if (context.signal.aborted) break;
      const candidate = await keepCandidate(posting, data);
      kept.push(candidate.id);
      scored += 1;
      if (passes(coverageOf(data), covers)) queued += 1;
    } catch (error) {
      // Another run kept it first: it's seen either way.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") continue;
      // One posting that fails doesn't stop the rest.
      if (error instanceof AiError) problem = error.message;
      else if (!context.signal.aborted) logServerError("job agent scoring", error);
    }
  }
  // Written before the step returns, so the next one starts where this one stopped.
  await updateRun(run.at, (current) => ({ ...current, scoring: { ...current.scoring!, cursor, scored, queued, spent, kept, problem } }));
  const found = (run.searches ?? []).reduce((sum, result) => sum + result.found, 0);
  return counts({ found, fresh: ordered.length, scored, drafted: 0, message: `Scored ${scored} so far.`, more: !context.signal.aborted });
}

/**
 * The run's last step: the drafts for the best of what it kept (#197, E26-6),
 * the message the run ends with, and the one message a scheduled run sends.
 */
async function finishRun(run: AgentRun, context: JobContext, settings: SettingsData): Promise<AgentScanResult> {
  const scoring = run.scoring!;
  const results = run.searches ?? [];
  const searches = await searchesOf(run.plan!);
  const pages = await pagesOf(results);
  // Pass two links newly created candidates to EVERY matching search, including overlaps whose duplicate posting was never scored separately.
  for (const [index, page] of pages.entries()) if (searches[index]) await attributeAgentCandidates(searches[index], page);
  const freshPages = pages.map((page, index) => {
    const keys = new Set(scoring.freshKeys[index] ?? []);
    return page.filter((posting) => keys.has(postingKey(posting)));
  });
  const covers = agentCoversOf(settings);
  // Auto-draft (#197, off by default): the best of this run's, one job each.
  let drafted = 0;
  if (settings.agentAutoDraft && settings.agentMaxDrafts > 0 && !context.signal.aborted) {
    await context.step("Preparing drafts");
    // Best fit first; one with no requirements is never drafted on its own (decided 17 November).
    const best = (
      await prisma.agentCandidate.findMany({
        where: { id: { in: scoring.kept }, status: AgentCandidateStatus.SCORED, skipReason: null, requirements: { gt: 0 } },
        select: { id: true, covered: true, requirements: true, mustMissing: true, createdAt: true },
      })
    )
      .map((candidate) => ({ id: candidate.id, coverage: candidateCoverage(candidate), at: candidate.createdAt.getTime() }))
      .filter((candidate) => passes(candidate.coverage, covers))
      .sort(byBestFit)
      .slice(0, settings.agentMaxDrafts);
    // Drafts it prepares on its own say so when they're ready (E26-6). A draft this run has begun is not
    // begun again: the finish may be resumed after a cut-off (#11). Recorded before it's started, so a
    // cut-off between the two can't start it a second time; the cost is a draft never begun, which the
    // user can prepare by hand.
    const begun = new Set(run.drafts ?? []);
    for (const { id } of best) {
      if (begun.has(id)) continue;
      await updateRun(run.at, (current) => ({ ...current, drafts: [...(current.drafts ?? []), id] }));
      await startJob(agentDraftJob, { candidateId: id, auto: true }, { key: draftJobKey(id) });
    }
    drafted = best.length;
  }
  const found = pages.reduce((sum, page) => sum + page.length, 0);
  // Unique postings: one found by two searches counts once, as the round-robin counts it.
  const fresh = roundRobinPostings(freshPages).length;
  const { scored, queued } = scoring;
  const waiting = `${queued} new ${queued === 1 ? "posting is" : "postings are"} waiting for a look.`;
  const scoredMessage =
    scored === 0
      ? (scoring.problem ?? "No postings could be scored this time.")
      : queued === 0
        ? `Scored ${scored} new ${scored === 1 ? "posting" : "postings"}; none ${coversLine(covers) ?? "covers enough of the requirements"}.`
        : drafted > 0
          ? `${waiting} Preparing ${drafted === 1 ? "a draft for the best one" : `drafts for the best ${drafted}`}.`
          : waiting;
  // Some were scored, but a profile's postings wait for its levels (E24-6).
  const waitingFor = scored > 0 && scoring.blocked ? ` Postings found for “${scoring.blocked.name}” wait until its levels are chosen in Profile → Jobs it's for.` : "";
  // Nothing new: the message says so, whatever was scored before.
  let message = fresh === 0 ? (found === 0 ? "The search found no postings this time." : "No new postings this time.") : scoredMessage + waitingFor;
  const failures = results.filter((search) => search.error);
  if (failures.length) message += ` ${failures.map((search) => `${search.searchName}: ${search.error}`).join(" ")}`;
  // And how many the employer list kept out before anything was scored (#236).
  message += employersNote(results);
  await recordRunEnd(run, message, results);
  // One message per scheduled run (E26-4); Run now and Positions' searches never send one. Whether
  // this run is a scheduled one is in its record, not in the call that finishes it (#11).
  if (!run.manual && !context.signal.aborted) await emit("agent.run.finished", await runSummary(results, freshPages));
  return counts({ found, fresh, scored, drafted, message, more: false });
}

/**
 * What a run's message says (E26-4, N2, N3): how many are new, each
 * search's new ones with its best, the portals that failed and why, and for
 * webhooks every new posting with the portals that found it and its scores
 * per profile. Never a posting's text.
 */
async function runSummary(results: readonly AgentSearchRun[], freshPages: readonly (readonly FoundPosting[])[]): Promise<EventData["agent.run.finished"]> {
  const unique = [...new Map(freshPages.flat().map((posting) => [postingKey(posting), posting])).values()];
  const [states, profiles] = await Promise.all([postingStates(unique), listProfiles()]);
  const profileName = (id: string) => profiles.find((profile) => profile.id === id)?.name ?? "";
  const several = profiles.length > 1;
  const best = (page: readonly FoundPosting[]) =>
    page
      .map((posting) => ({ posting, fit: states.get(postingKey(posting))?.score ?? null }))
      .filter((entry) => entry.fit !== null)
      .map((entry) => ({ ...entry, coverage: coverageOf(entry.fit), at: 0 }))
      .sort(byBestFit)[0];
  const failed = new Map<string, string>();
  for (const search of results) for (const portal of search.portals ?? []) if (portal.status === "failed" && !failed.has(portal.id)) failed.set(portal.id, portal.message ?? "It didn't answer.");
  const ran = results.flatMap((search) => search.postingSearchId ?? []);
  return {
    newCount: unique.length,
    searches: results.map((search, index) => {
      const top = best(freshPages[index] ?? []);
      return {
        name: search.searchName,
        newCount: freshPages[index]?.length ?? 0,
        best: top ? { title: top.posting.title, company: top.posting.company, coverage: top.coverage.total > 0 ? { hit: top.coverage.hit, total: top.coverage.total } : null, profile: several ? profileName(top.fit!.profileId) : "" } : null,
      };
    }),
    failed: [...failed].map(([id, why]) => ({ portal: sourceInfo(id).name, why })),
    postings: unique.map((posting) => {
      const state = states.get(postingKey(posting));
      return {
        title: posting.title,
        company: posting.company,
        place: posting.place,
        url: posting.url,
        portals: (state?.foundOn ?? [{ portal: posting.source, url: posting.url }]).map((entry) => sourceInfo(entry.portal).name),
        scores: (state?.scores ?? []).map((fit) => ({ profile: profileName(fit.profileId), score: fit.score })),
      };
    }),
    // Positions, filtered to the run: its search, or its searches together, best first.
    path: ran.length > 0 ? `/jobs?found=${ran.join(",")}` : "/jobs?found=agent",
  };
}

/** Newest-first within each search; cycle searches, skipping shared identities. */
export function roundRobinPostings(pages: readonly (readonly FoundPosting[])[]): FoundPosting[] {
  const queues = pages.map((page) => page.toSorted(newestFirst));
  const seen = new Set<string>();
  const ordered: FoundPosting[] = [];
  while (queues.some((queue) => queue.length)) {
    for (const queue of queues) {
      while (queue.length) {
        const posting = queue.shift()!;
        const key = agentDedupeKey(posting);
        if (seen.has(key) || seen.has(postingKey(posting))) continue;
        seen.add(key);
        seen.add(postingKey(posting));
        ordered.push(posting);
        break;
      }
    }
  }
  return ordered;
}

/**
 * Keeps a scored posting as a candidate; one a run skipped before (E32-5)
 * becomes that candidate, with its skip gone.
 */
async function keepCandidate(posting: FoundPosting, fit: PostingFit): Promise<{ id: string }> {
  const data = candidateData(posting, fit);
  const skipped = await prisma.agentCandidate.findFirst({
    where: { skipReason: { not: null }, OR: [{ source: posting.source, externalId: posting.externalId }, { dedupeKey: agentDedupeKey(posting) }] },
    select: { id: true },
  });
  if (!skipped) return prisma.agentCandidate.create({ data, select: { id: true } });
  return prisma.agentCandidate.update({ where: { id: skipped.id }, data: { ...data, skipReason: null, status: AgentCandidateStatus.SCORED }, select: { id: true } });
}

/** Keeps postings a run didn't score, with why (E32-5); one it knows already, scored or skipped, stays as it is. */
async function skipCandidates(postings: readonly FoundPosting[], reason: SkipReason): Promise<number> {
  let kept = 0;
  for (const posting of postings) {
    try {
      await prisma.agentCandidate.create({ data: { ...candidateData(posting, { score: 0, reasons: [], redFlags: [] }), skipReason: reason } });
      kept += 1;
    } catch (error) {
      // Known already (the same job, or this posting): nothing to add.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") continue;
      throw error;
    }
  }
  return kept;
}

/** Postings a run found that the user already saved, applied for, archived or dismissed: skipped, saying which (E32-5). */
async function skipKnown(postings: readonly FoundPosting[]): Promise<void> {
  const states = await postingStates(postings);
  const of = (reason: SkipReason) =>
    postings.filter((posting) => {
      const state = states.get(postingKey(posting));
      if (!state) return false;
      return reason === "dismissed" ? state.dismissed : !state.dismissed && (state.saved || state.applicationId !== null || state.archived);
    });
  await skipCandidates(of("dismissed"), "dismissed");
  await skipCandidates(of("known"), "known");
}
