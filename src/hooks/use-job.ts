"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { JobView } from "@/lib/jobs/runner";

const POLL_MS = 1500;
/** What a job that's no longer there ends with. */
export const JOB_GONE = "This is no longer kept: it was used or deleted.";
const finished = (job: JobView) => job.status === "DONE" || job.status === "FAILED";

/**
 * Follows a background job (E6-7) by asking its status endpoint every
 * `POLL_MS` until it's done or failed (A6b). Pass the id kept in the URL or on
 * the record, so a reloaded page picks the job up where it is. Bump
 * `revision` after a Retry to follow the job's new run. `onChange` hears
 * every update, e.g. to move on once the job is done.
 */
export function useJob<R = unknown>(
  id: string | null,
  revision = 0,
  onChange?: (job: JobView<R>) => void,
): JobView<R> | null {
  const [state, setState] = useState<{ id: string; job: JobView<R> } | null>(null);
  const listener = useRef(onChange);
  useLayoutEffect(() => {
    listener.current = onChange;
  });

  useEffect(() => {
    if (!id) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = (job: JobView<R>) => {
      if (stopped) return;
      setState({ id, job });
      listener.current?.(job);
    };

    const poll = async () => {
      try {
        const response = await fetch(`/api/jobs/${id}`);
        // Used, discarded or past "Keep task data for": asking again won't bring it back.
        if (response.status === 404) return update({ id, type: "", status: "FAILED", step: null, error: JOB_GONE, result: null });
        if (response.ok) {
          const job = (await response.json()) as JobView<R>;
          update(job);
          if (finished(job)) return;
        }
      } catch {
        // Offline for a moment: try again.
      }
      if (!stopped) timer = setTimeout(poll, POLL_MS);
    };

    void poll();

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id, revision]);

  return state && state.id === id ? state.job : null;
}
