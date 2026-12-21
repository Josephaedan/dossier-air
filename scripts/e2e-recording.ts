// The end-to-end run's recording mode (`yarn test:e2e:record`, see
// docs/agents/pr-standard.md). Off by default, so `yarn test:e2e` and CI run at
// full speed. With E2E_RECORD=1, Playwright waits a moment before each action
// (slowMo), a spec that opts in (e2e/record.ts) holds the screen after each
// step, and every spec is recorded on video, so the recording can be watched.

/** The pause before each browser action in recording mode. */
export const E2E_RECORD_SLOW_MO_MS = 1000;

/** How long the screen holds after each step of a spec that opts in, in recording mode. */
export const E2E_RECORD_HOLD_MS = 1500;

/**
 * The Playwright `use` options that turn recording mode on, or none when
 * E2E_RECORD isn't set (so the normal run's options are unchanged).
 */
export function e2eRecordingUse(env: Record<string, string | undefined>): {
  launchOptions?: { slowMo: number };
  video?: "on";
} {
  if (!env.E2E_RECORD) return {};
  return { launchOptions: { slowMo: E2E_RECORD_SLOW_MO_MS }, video: "on" };
}

/** How long to hold the screen after each step: nothing unless recording. */
export function e2eRecordingHoldMs(env: Record<string, string | undefined>): number {
  return env.E2E_RECORD ? E2E_RECORD_HOLD_MS : 0;
}
