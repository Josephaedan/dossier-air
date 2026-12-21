"use server";

import { z } from "zod";

import { action, ActionError } from "@/lib/action";
import { ContentSourceError } from "@/lib/content-source/adapter";
import { GitHubContentAdapter, normalizeContentPath, parseRepoSlug } from "@/lib/content-source/github";
import { syncFromPortfolio } from "@/lib/content-source/sync";
import { env } from "@/lib/env";
import { logServerError } from "@/lib/log";
import { applySecretChange, CONTENT_SOURCE_TOKEN, decryptSecret, secretState, SecretUnreadable, type SecretState } from "@/lib/secrets";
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
  const settings = await loadSettings();
  if (settings.contentSource !== "git") {
    throw new ActionError("Switch the Content source to Git repository first.");
  }
  if (!settings.contentSourceRepo) {
    throw new ActionError("Enter a repository (owner/repo) and save it first.");
  }
  if (!settings.contentSourceTokenEnc) {
    throw new ActionError("Add a GitHub token scoped to this repository first.");
  }

  let token: string;
  try {
    token = decryptSecret(CONTENT_SOURCE_TOKEN, settings.contentSourceTokenEnc);
  } catch (error) {
    if (error instanceof SecretUnreadable) {
      throw new ActionError("The saved repository token can't be read. Enter it again.");
    }
    throw error;
  }

  const adapter = new GitHubContentAdapter({
    repo: settings.contentSourceRepo,
    branch: settings.contentSourceBranch ?? "main",
    contentPath: settings.contentSourcePath ?? "content",
    token,
    apiBaseUrl: env.DOSSIER_GITHUB_TEST_BASE_URL,
  });

  try {
    const result = await syncFromPortfolio(adapter);
    toast("Synced from portfolio.");
    return result;
  } catch (error) {
    if (error instanceof ContentSourceError) throw new ActionError(error.message);
    logServerError("Syncing from portfolio", error);
    throw new ActionError(error instanceof Error ? error.message : "Couldn't sync from portfolio. Try again.");
  }
});
