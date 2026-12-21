import { NextResponse } from "next/server";

import { isAiConfigured } from "@/lib/ai/config";
import { discardProfileImports, importProfileJob } from "@/lib/jobs/import-profile";
import { startJob } from "@/lib/jobs/runner";
import { docIdFromLink } from "@/lib/google/doc-link";
import { exportDocText } from "@/lib/google/docs";
import { GoogleError } from "@/lib/google/errors";
import { resumeText } from "@/lib/resume-text";
import { route } from "@/lib/route";

const PDF_HINT = "download it as a PDF (File → Download → PDF) and upload that instead";
const NOT_LINK = "That isn't a Google Docs link. Paste the link of a Google Doc, or upload your resume as a file.";
const NOT_CONNECTED = `Google isn't connected, so Dossier Air can't read that Doc. Connect Google in Settings → Google, or ${PDF_HINT}.`;
const RECONNECT = `Google no longer accepts Dossier Air's access. Reconnect Google in Settings → Google, or ${PDF_HINT}.`;
const PERMISSION = "Dossier Air needs permission to read Google Docs. Allow it, then paste the link again.";
const UNREADABLE = `Dossier Air couldn't read that Doc. Check that it's yours or shared with you, or ${PDF_HINT}.`;
const TRY_AGAIN = "Google had a problem reading that Doc. Try again in a moment.";
const SLOW_DOWN = "Google asks Dossier Air to slow down. Try again in a few minutes.";
const TOO_BIG = `That Doc is too big for Dossier Air to read. ${PDF_HINT}.`;

/** Which permission a reading needs first: the one `/api/google/connect?scopes=` names (D1). */
const PERMISSION_NAME = "docs";

/**
 * What to say when reading the Doc failed (D1). Google's refusals (403, 404)
 * mean the Doc can't be read by this Owner; its own trouble and rate limits
 * are for trying again; a token Google no longer takes means reconnecting.
 */
function docFailure(error: GoogleError): { status: number; body: { error: string; allow?: string } } {
  switch (error.problem) {
    case "missing-scope":
      return { status: 409, body: { error: PERMISSION, allow: PERMISSION_NAME } };
    case "not-configured":
    case "not-connected":
    case "rejected":
      return { status: 409, body: { error: NOT_CONNECTED } };
    case "revoked":
      return { status: 409, body: { error: RECONNECT } };
    case "too-big":
      return { status: 400, body: { error: TOO_BIG } };
    case "quota":
      return { status: 400, body: { error: SLOW_DOWN } };
    case "unavailable":
      if (error.status === 403 || error.status === 404) return { status: 400, body: { error: UNREADABLE } };
      return { status: 400, body: { error: TRY_AGAIN } };
    default:
      return { status: 400, body: { error: UNREADABLE } };
  }
}

/**
 * Starts a profile import from a Google Doc the Owner linked (D1): the Doc is
 * read as text through their Google connection, then imported exactly like an
 * uploaded file. Nothing but the Doc's id from the link is ever requested.
 */
export const POST = route(async (request) => {
  if (!(await isAiConfigured())) {
    return NextResponse.json({ error: "Choose an AI provider in Settings first: it's what reads the resume." }, { status: 409 });
  }
  const body = (await request.json().catch(() => null)) as { link?: unknown } | null;
  const docId = typeof body?.link === "string" ? docIdFromLink(body.link) : null;
  if (!docId) return NextResponse.json({ error: NOT_LINK }, { status: 400 });

  let text: string;
  try {
    text = await exportDocText(docId);
  } catch (error) {
    if (!(error instanceof GoogleError)) throw error;
    const failure = docFailure(error);
    return NextResponse.json(failure.body, { status: failure.status });
  }

  // The Doc's text is read as a plain text file would be.
  const read = await resumeText(new TextEncoder().encode(text));
  if (!read.ok) return NextResponse.json({ error: read.error }, { status: 400 });
  await discardProfileImports();
  const jobId = await startJob(importProfileJob, { resume: read.text }, { key: "profile-import" });
  return NextResponse.json({ jobId });
});
