import "server-only";

import { z } from "zod";

import { defineJob, startJob } from "@/lib/jobs/runner";

import { agentScanResultSchema, runAgentStep } from "./run";

/** Keyed so the schedule and Run now find a run that's queued or running. */
export const AGENT_JOB_KEY = "agent";

/**
 * One step of the run (#11): one search, one batch of scoring, or the finish. A step that isn't
 * the run's last queues the next one once it has let go of the scan lock, so a run goes on
 * without waiting for the schedule; if that step can't start, the schedule call resumes the run.
 */
export const agentScanJob = defineJob({
  type: "agent-scan",
  input: z.object({ manual: z.boolean() }),
  result: agentScanResultSchema,
  run: async (input, context) => {
    const result = await runAgentStep(input, context);
    if (result.more) await startJob(agentScanJob, input, { key: AGENT_JOB_KEY });
    return result;
  },
});
