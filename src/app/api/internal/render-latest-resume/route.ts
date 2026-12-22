import { NextResponse } from "next/server";

import { JobStatus } from "@/generated/prisma/enums";
import { scheduleJobHere } from "@/lib/jobs/runner";
import { prisma } from "@/lib/prisma";
import { RENDER_HANDOFF_HEADER, verifyRenderHandoffToken } from "@/lib/public-resume/handoff-token";
import { renderLatestResumeJob } from "@/lib/public-resume/render-job";
import { loadSavedSetup } from "@/lib/setup/state";

// Where the Latest resume's render runs on Vercel (#62, ADR-0007). Of the
// functions a profile edit can come from, almost none ship Chromium, so the job
// is queued there and handed to this one, which does (next.config.ts). It is
// called by the app itself, not by a browser, so it takes no session: it checks
// a short-lived token only this deployment can make (handoff-token.ts), and it
// is let past the proxy for that reason (src/proxy.ts).

// The render runs here after the answer, so this is how long it may take, with the
// job's wait before it. Vercel's default limit is 300 s, which STALLED_AFTER_MS allows for.
export const maxDuration = 300;

const NO_STORE = { "cache-control": "no-store" };
const MAX_BODY_CHARS = 512;

const answer = (status: number, error?: string) => NextResponse.json(error ? { error } : { ok: true }, { status, headers: NO_STORE });

export async function POST(request: Request) {
  // Everything up to the database lookup costs a stranger's call nothing: no token, no work.
  const token = request.headers.get(RENDER_HANDOFF_HEADER);
  if (!token) return answer(401, "Missing token.");
  let jobId: unknown;
  try {
    const text = await request.text();
    jobId = text.length <= MAX_BODY_CHARS ? (JSON.parse(text) as { jobId?: unknown }).jobId : undefined;
  } catch {
    jobId = undefined;
  }
  if (typeof jobId !== "string" || jobId.length === 0 || jobId.length > 100) return answer(400, "Send the job's id as JSON: { jobId }.");
  await loadSavedSetup();
  if (!verifyRenderHandoffToken(token, jobId)) return answer(401, "Invalid token.");

  const job = await prisma.job.findUnique({ where: { id: jobId }, select: { type: true, status: true } });
  if (job?.type !== renderLatestResumeJob.type) return answer(404, "No such job.");
  // The runner's claim is what keeps a repeated call from running it twice; this just says so.
  if (job.status !== JobStatus.QUEUED) return answer(409, "That job isn't waiting to run.");

  scheduleJobHere(jobId);
  return answer(202);
}
