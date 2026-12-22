"use server";

import { z } from "zod";

import { action, ActionError } from "@/lib/action";
import { ContentSourceError } from "@/lib/content-source/adapter";
import { normalizeContentPath, parseRepoSlug } from "@/lib/content-source/github";
import { clearProposals, pushProposals } from "@/lib/content-source/proposals";
import { loadGitHubContentAdapter, syncFromPortfolio } from "@/lib/content-source/sync";
import { logServerError } from "@/lib/log";
import { applySecretChange, CONTENT_SOURCE_TOKEN, secretState, type SecretState } from "@/lib/secrets";
import { loadSettings, saveSettings } from "@/lib/settings-data";

export type ContentSourceView = {
  source: "dossier" | "git";
  repo: string;
  branch: string;
  contentPath: string;
  tokenState: SecretState;
  lastSyncedAt: string | null;
};

const tokenChangeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("keep") }),
  z.object({ action: z.literal("clear") }),
  z.object({ action: z.literal("set"), value: z.string().max(500) }),
]);

/** Saves the Content source settings and encrypts the repository token (#22). */
export const saveContentSource = action(
  z.object({
    source: z.enum(["dossier", "git"]),
    repo: z.string().trim().max(300),
    branch: z.string().trim().max(200),
    contentPath: z.string().trim().max(300),
    token: tokenChangeSchema,
  }),
  async ({ source, repo, branch, contentPath, token }, { toast }) => {
    const normalizedRepo = repo.trim();
    if (source === "git") {
      const slug = parseRepoSlug(normalizedRepo);
      if (!slug) {
        throw new ActionError("Enter the repository as owner/repo (for example, octocat/portfolio).");
      }
    }

    const current = await loadSettings();
    const tokenEnc = applySecretChange(CONTENT_SOURCE_TOKEN, current.contentSourceTokenEnc, token);
    const normalizedBranch = branch.trim() || "main";
    const normalizedPath = normalizeContentPath(contentPath);
    const repoValue = normalizedRepo ? (parseRepoSlug(normalizedRepo) ? `${parseRepoSlug(normalizedRepo)!.owner}/${parseRepoSlug(normalizedRepo)!.repo}` : normalizedRepo) : null;

    const sameRepository =
      source === "git" &&
      current.contentSource === "git" &&
      current.contentSourceRepo === repoValue &&
      (current.contentSourceBranch ?? "main") === normalizedBranch &&
      (current.contentSourcePath ?? "content") === normalizedPath;
    // What was proposed belongs to the repository it was sent to.
    if (!sameRepository) await clearProposals();

    await saveSettings({
      contentSource: source,
      contentSourceRepo: repoValue,
      contentSourceBranch: normalizedBranch,
      contentSourcePath: normalizedPath,
      contentSourceTokenEnc: tokenEnc,
    });

    toast("Content source saved.");
    return {
      source,
      repo: repoValue ?? "",
      branch: normalizedBranch,
      contentPath: normalizedPath,
      tokenState: secretState(CONTENT_SOURCE_TOKEN, tokenEnc),
      lastSyncedAt: current.contentSourceLastSyncedAt,
    } satisfies ContentSourceView;
  },
);

/** Reads Portfolio content from the connected GitHub repository into the Public profile (#22). */
export const syncPortfolioNow = action(z.object({}), async (_input, { toast }) => {
  const loaded = await loadGitHubContentAdapter();
  if (!loaded.ok) {
    throw new ActionError(loaded.error);
  }

  try {
    const result = await syncFromPortfolio(loaded.adapter);
    toast("Synced from portfolio.");
    return result;
  } catch (error) {
    if (error instanceof ContentSourceError) throw new ActionError(error.message);
    logServerError("Syncing from portfolio", error);
    throw new ActionError("Couldn't sync from portfolio. Try again.");
  }
});

/** Sends the Proposed changes now, for when GitHub couldn't be reached before (#24). */
export const sendProposedChanges = action(z.object({}), async (_input, { toast }) => {
  const loaded = await loadGitHubContentAdapter();
  if (!loaded.ok) throw new ActionError(loaded.error);
  const outcome = await pushProposals(loaded.adapter);
  if (outcome.status === "failed") throw new ActionError(outcome.error);
  if (outcome.status === "pushed") toast("Sent the Proposed changes to GitHub.");
  else if (outcome.status === "busy") toast("They're being sent already.");
  else toast("Nothing to send.");
  return { status: outcome.status, pullRequest: outcome.status === "pushed" ? outcome.pullRequest : null };
});
