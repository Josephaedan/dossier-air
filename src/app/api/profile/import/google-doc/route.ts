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
const PERMISSION = "Dossier Air needs permission to read Google Docs. Allow it, then paste the link again.";
const UNREADABLE = `Dossier Air couldn't read that Doc. Check that it's yours or shared with you, or ${PDF_HINT}.`;
/** Where Google's consent for reading Docs comes back to: the Resume import (D1). */
const ALLOW_DOCS = "/api/google/connect?scopes=docs&return=/profile/import";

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
    // Without the Drive permission Google is never asked; a refusal from Drive itself carries its status.
    if (error.problem === "scope" && error.status === undefined) return NextResponse.json({ error: PERMISSION, allow: ALLOW_DOCS }, { status: 409 });
    if (error.problem === "not-configured" || error.problem === "not-connected" || error.problem === "revoked") {
      return NextResponse.json({ error: NOT_CONNECTED }, { status: 409 });
    }
    return NextResponse.json({ error: UNREADABLE }, { status: 400 });
  }

  // The Doc's text is read as a plain text file would be.
  const read = await resumeText(new TextEncoder().encode(text));
  if (!read.ok) return NextResponse.json({ error: read.error }, { status: 400 });
  await discardProfileImports();
  const jobId = await startJob(importProfileJob, { resume: read.text }, { key: "profile-import" });
  return NextResponse.json({ jobId });
});
