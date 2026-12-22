import "server-only";

import type { PrismaClient } from "@/generated/prisma/client";
import { env } from "@/lib/env";
import { prisma as defaultPrisma } from "@/lib/prisma";
import { CONTENT_SOURCE_TOKEN, decryptSecret, SecretUnreadable } from "@/lib/secrets";
import { loadSettings } from "@/lib/settings-data";

import { ContentSourceError } from "./adapter";
import { GitHubContentAdapter } from "./github";

/**
 * Loads the configured GitHub Content source adapter and decrypts its token.
 * Shared by the Settings action, the automatic sync route and the pull request
 * job so validation and malformed-repo handling stay in one place.
 */
export async function loadGitHubContentAdapter(
  db: PrismaClient = defaultPrisma,
): Promise<{ ok: true; adapter: GitHubContentAdapter } | { ok: false; error: string }> {
  const settings = await loadSettings(db);
  if (settings.contentSource !== "git") {
    return { ok: false, error: "Switch the Content source to Git repository first." };
  }
  if (!settings.contentSourceRepo) {
    return { ok: false, error: "Enter a repository (owner/repo) and save it first." };
  }
  if (!settings.contentSourceTokenEnc) {
    return { ok: false, error: "Add a GitHub token scoped to this repository first." };
  }

  let token: string;
  try {
    token = decryptSecret(CONTENT_SOURCE_TOKEN, settings.contentSourceTokenEnc);
  } catch (error) {
    if (error instanceof SecretUnreadable) {
      return { ok: false, error: "The saved repository token can't be read. Enter it again." };
    }
    throw error;
  }

  try {
    const adapter = new GitHubContentAdapter({
      repo: settings.contentSourceRepo,
      branch: settings.contentSourceBranch ?? "main",
      contentPath: settings.contentSourcePath ?? "content",
      token,
      apiBaseUrl: env.DOSSIER_GITHUB_TEST_BASE_URL,
    });
    return { ok: true, adapter };
  } catch (error) {
    if (error instanceof ContentSourceError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}
