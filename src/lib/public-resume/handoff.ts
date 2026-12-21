import "server-only";

import { env } from "@/lib/env";
import { JobHandOffError } from "@/lib/jobs/runner";
import { onVercel } from "@/lib/pdf/browser-launch";

import { RENDER_HANDOFF_HEADER, signRenderHandoffToken } from "./handoff-token";

// On Vercel only some functions ship Chromium (ADR-0007), and the one that
// queues the Latest resume's render is usually not one of them: it's whatever
// function handled a profile edit. So the job is handed to the one that does
// (src/app/api/internal/render-latest-resume), over the deployment's public
// address, and runs there (#62).

/** The route that runs the render; the only function besides the printing ones that ships Chromium for it. */
export const RENDER_ROUTE_PATH = "/api/internal/render-latest-resume";
/** The route only acknowledges, and does the work after answering, so this is for how long it may take to say so. */
const HANDOFF_TIMEOUT_MS = 15_000;
const BYPASS_HEADER = "x-vercel-protection-bypass";

const NOT_REACHED = "Couldn't hand the render to the function that has Chromium";
const ADDRESS_HINT = "Set DOSSIER_PUBLIC_URL to the address Dossier Air is reached at, or turn on Protection Bypass for Automation in the Vercel project.";

/**
 * Where to call, from what the deployment itself says, never from a request's Host header
 * (the token would go wherever a request said). Deployment Protection (on by default) answers
 * a plain request to VERCEL_URL with a login page or a 401, but leaves production domains open:
 *  - production: DOSSIER_PUBLIC_URL, else the project's production domain, else VERCEL_URL;
 *  - previews: the preview itself (VERCEL_URL) with the project's bypass secret, which is only ever
 *    sent there; with no secret, DOSSIER_PUBLIC_URL as PDF printing does, else VERCEL_URL.
 */
function target(): { origin: string; bypass?: string } {
  const own = env.VERCEL_URL ? `https://${env.VERCEL_URL}` : undefined;
  const bypass = env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (env.VERCEL_ENV === "preview" || env.VERCEL_ENV === "development") {
    if (own && bypass) return { origin: own, bypass };
    if (env.DOSSIER_PUBLIC_URL) return { origin: env.DOSSIER_PUBLIC_URL };
    if (own) return { origin: own };
  } else {
    if (env.DOSSIER_PUBLIC_URL) return { origin: env.DOSSIER_PUBLIC_URL };
    if (env.VERCEL_PROJECT_PRODUCTION_URL) return { origin: `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` };
    if (own) return { origin: own, bypass };
  }
  throw new JobHandOffError(`${NOT_REACHED}: the app doesn't know its own address. ${ADDRESS_HINT}`);
}

/**
 * On Vercel, asks the Chromium function to run job `jobId`, and returns true once it has
 * accepted it; elsewhere returns false and the job runs in-process. Throws a `JobHandOffError`
 * saying what went wrong if it can't be reached or doesn't accept, which the runner turns into
 * a failed job. A redirect counts as a refusal: it is Deployment Protection's login page.
 */
export async function handOffLatestResume(jobId: string): Promise<boolean> {
  if (!onVercel()) return false;
  const { origin, bypass } = target();
  const headers: Record<string, string> = { "content-type": "application/json", [RENDER_HANDOFF_HEADER]: signRenderHandoffToken(jobId) };
  if (bypass) headers[BYPASS_HEADER] = bypass;
  let response: Response;
  try {
    response = await fetch(`${origin}${RENDER_ROUTE_PATH}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jobId }),
      redirect: "manual",
      signal: AbortSignal.timeout(HANDOFF_TIMEOUT_MS),
    });
  } catch {
    throw new JobHandOffError(`${NOT_REACHED}: the request to ${new URL(origin).host} failed. ${ADDRESS_HINT}`);
  }
  // Nothing is read from the answer, so the connection is let go.
  void response.body?.cancel().catch(() => undefined);
  if (response.status < 200 || response.status >= 300) {
    throw new JobHandOffError(`${NOT_REACHED}: ${new URL(origin).host} answered ${response.status}. ${ADDRESS_HINT}`);
  }
  return true;
}
