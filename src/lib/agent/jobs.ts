import "server-only";

import { z } from "zod";

import { defineJob } from "@/lib/jobs/runner";

import { agentScanResultSchema, runAgentStep } from "./run";

/** Keyed so the schedule and Run now find a run that's queued or running. */
export const AGENT_JOB_KEY = "agent";

/**
 * One step of the run (#11): one search, one batch of scoring, or the finish. The job runs that
 * one step in its own call and queues nothing after it, so no call runs two steps and none
 * outlasts the function's limit. The next step is taken by the next call: the schedule (which
 * resumes an open run at once) or Run now, which the Agent screen calls again while a run goes on.
 */
export const agentScanJob = defineJob({
  type: "agent-scan",
  input: z.object({ manual: z.boolean() }),
  result: agentScanResultSchema,
  run: (input, context) => runAgentStep(input, context),
});
