import { NextResponse } from "next/server";

import { ContentSourceError } from "@/lib/content-source/adapter";
import {
  LATEST_RESUME_RENDER_WARNING,
  loadGitHubContentAdapter,
  MissingPublicProfileError,
  syncFromPortfolio,
} from "@/lib/content-source/sync";
import { env } from "@/lib/env";
import { logServerError } from "@/lib/log";
import { scheduleCallAllowed } from "@/lib/schedule/secret";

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

  const loaded = await loadGitHubContentAdapter();
  if (!loaded.ok) {
    return NextResponse.json({ ok: false, error: loaded.error }, { status: 409, headers: NO_STORE });
  }

  try {
    const result = await syncFromPortfolio(loaded.adapter);
    if (result.warnings.includes(LATEST_RESUME_RENDER_WARNING)) {
      return NextResponse.json(
        { ok: false, error: LATEST_RESUME_RENDER_WARNING, ...result },
        { status: 500, headers: NO_STORE },
      );
    }
    return NextResponse.json({ ok: true, ...result }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof MissingPublicProfileError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 409, headers: NO_STORE });
    }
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
