import "server-only";

import { z } from "zod";

import { defineJob } from "@/lib/jobs/runner";
import { prisma } from "@/lib/prisma";
import { PRINT_PUBLIC_PATH } from "@/lib/pdf/pages";
import { renderPdfWithPreview } from "@/lib/pdf/render";
import { loadSettings } from "@/lib/settings-data";

import { removeLatestResume, storeLatestResume } from "./latest";
import { handOffLatestResume } from "./handoff";
import { publicProfileId } from "./profile";

/** The jobs that render the Latest resume share this key, so they're found together. */
export const LATEST_RESUME_JOB_KEY = "public-resume";
/** The step a job names once it has begun to render: an edit made after that needs a render of its own. */
export const RENDERING_STEP = "Rendering";

/**
 * How long a job waits before it renders, so a burst of edits made meanwhile
 * (the queue folds them into it) is rendered once. Changed by tests.
 */
export const latestResumeTiming = { ms: 5000 };

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

/**
 * Renders the Latest resume in the background after an edit to the Public
 * profile (#15), so the edit doesn't wait for Chromium. It looks at the
 * settings when it runs, not when it was queued: nothing is rendered if the
 * Public resume has been turned off meanwhile, and the stored PDF goes if the
 * Public profile was deleted. A render that a newer job has overtaken doesn't
 * replace the newer one's file.
 */
export const renderLatestResumeJob = defineJob({
  type: "render-latest-resume",
  // It asks no AI provider, so it doesn't take a slot from the AI jobs.
  beside: true,
  // On Vercel, run in the function that ships Chromium, not whichever one queued it (#62).
  handOff: handOffLatestResume,
  input: z.object({}),
  result: z.object({ rendered: z.boolean() }),
  async run(_input, { id, step, signal }) {
    await wait(latestResumeTiming.ms, signal);
    signal.throwIfAborted();
    const settings = await loadSettings();
    if (!settings.publicResume) return { rendered: false };
    if (!(await publicProfileId(settings))) {
      await removeLatestResume();
      return { rendered: false };
    }
    await step(RENDERING_STEP);
    const rendered = await renderPdfWithPreview(PRINT_PUBLIC_PATH);
    const mine = await prisma.job.findUnique({ where: { id }, select: { createdAt: true } });
    const newer = mine
      ? await prisma.job.count({ where: { key: LATEST_RESUME_JOB_KEY, type: "render-latest-resume", createdAt: { gt: mine.createdAt }, status: { not: "FAILED" } } })
      : 0;
    if (newer > 0) return { rendered: false };
    await storeLatestResume(rendered);
    return { rendered: true };
  },
});
