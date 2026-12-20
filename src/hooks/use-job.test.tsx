import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { JOB_GONE, useJob } from "./use-job";

const job = (status: string, step: string | null = null, result: unknown = null) => ({
  id: "job-1",
  type: "extract",
  status,
  step,
  error: null,
  result,
});

/** A stand-in for the job status endpoint: each poll answers with the next state. */
function stubStatus(...states: Response[]) {
  const fetch = vi.fn(async () => states.length > 1 ? states.shift()! : states[0].clone());
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

/** Counts browser event streams; the hook must not open any (A6b). */
let streams = 0;
beforeEach(() => {
  streams = 0;
  vi.stubGlobal(
    "EventSource",
    class {
      constructor() {
        streams += 1;
      }
      close() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("useJob", () => {
  it("polls the job's status endpoint, shows each step, and stops once it's done", async () => {
    const fetch = stubStatus(
      Response.json(job("RUNNING", "Reading the posting")),
      Response.json(job("DONE", "Reading the posting", { ok: true })),
    );
    const { result } = renderHook(() => useJob("job-1"));
    await waitFor(() => expect(result.current).toMatchObject({ status: "RUNNING", step: "Reading the posting" }), { timeout: 4_000 });
    await waitFor(() => expect(result.current).toMatchObject({ status: "DONE", result: { ok: true } }), { timeout: 4_000 });
    expect(fetch).toHaveBeenCalledWith("/api/jobs/job-1");
    const polls = fetch.mock.calls.length;
    // Longer than the poll interval: a finished job isn't asked about again.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(fetch.mock.calls.length).toBe(polls);
    expect(streams).toBe(0);
  });

  it("keeps polling through a failed request, and stops once the job fails", async () => {
    const fetch = vi
      .fn<() => Promise<Response>>()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(Response.json(job("FAILED", "Reading the posting")));
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => useJob("job-1"));
    await waitFor(() => expect(result.current?.status).toBe("FAILED"), { timeout: 4_000 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("stops asking about a job that's gone, and says so", async () => {
    const fetch = stubStatus(Response.json({ error: "That job doesn't exist." }, { status: 404 }));
    const { result } = renderHook(() => useJob("job-1"));
    await waitFor(() => expect(result.current).toMatchObject({ status: "FAILED", error: JOB_GONE }), { timeout: 4_000 });
    // Longer than the poll interval.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("follows nothing without an id, and starts over for a new run", async () => {
    const fetch = stubStatus(Response.json(job("FAILED")), Response.json(job("RUNNING", "Again")));
    const { result, rerender } = renderHook(({ revision }) => useJob("job-1", revision), { initialProps: { revision: 0 } });
    await waitFor(() => expect(result.current?.status).toBe("FAILED"), { timeout: 4_000 });
    rerender({ revision: 1 });
    await waitFor(() => expect(result.current?.step).toBe("Again"), { timeout: 4_000 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(renderHook(() => useJob(null)).result.current).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
