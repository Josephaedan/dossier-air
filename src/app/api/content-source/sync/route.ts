import { NextResponse } from "next/server";

import { ContentSourceError } from "@/lib/content-source/adapter";
import { GitHubContentAdapter } from "@/lib/content-source/github";
import { syncFromPortfolio } from "@/lib/content-source/sync";
import { env } from "@/lib/env";
import { logServerError } from "@/lib/log";
import { scheduleCallAllowed } from "@/lib/schedule/secret";
import { CONTENT_SOURCE_TOKEN, decryptSecret, SecretUnreadable } from "@/lib/secrets";
import { loadSettings } from "@/lib/settings-data";

const NO_STORE = { "cache-control": "no-store" };

/**
 * Automatic portfolio sync endpoint (#23): called by a GitHub Actions workflow
 * in the content repository on pushes to the default branch. Authenticated with
 * `Authorization: Bearer <CONTENT_SYNC_SECRET>` (same constant-time check as
 * the schedule endpoints).
 */
export async function POST(request: Request) {
  if (!scheduleCallAllowed(request.headers.get("authorization"), env.CONTENT_SYNC_SECRET)) {
    return NextResponse.json(
      { ok: false, error: "Send the CONTENT_SYNC_SECRET as a bearer token: Authorization: Bearer <secret>." },
      { status: 401, headers: NO_STORE },
    );
  }

  const settings = await loadSettings();
  if (settings.contentSource !== "git") {
    return NextResponse.json(
      { ok: false, error: "Switch the Content source to Git repository first." },
      { status: 409, headers: NO_STORE },
    );
  }
  if (!settings.contentSourceRepo) {
    return NextResponse.json(
      { ok: false, error: "Enter a repository (owner/repo) and save it first." },
      { status: 409, headers: NO_STORE },
    );
  }
  if (!settings.contentSourceTokenEnc) {
    return NextResponse.json(
      { ok: false, error: "Add a GitHub token scoped to this repository first." },
      { status: 409, headers: NO_STORE },
    );
  }

  let token: string;
  try {
    token = decryptSecret(CONTENT_SOURCE_TOKEN, settings.contentSourceTokenEnc);
  } catch (error) {
    if (error instanceof SecretUnreadable) {
      return NextResponse.json(
        { ok: false, error: "The saved repository token can't be read. Enter it again." },
        { status: 409, headers: NO_STORE },
      );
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
    return NextResponse.json({ ok: true, ...result }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof ContentSourceError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 502, headers: NO_STORE });
    }
    logServerError("Automatic portfolio sync", error);
    return NextResponse.json(
      { ok: false, error: "Couldn't sync from portfolio. Try again." },
      { status: 500, headers: NO_STORE },
    );
  }
}
