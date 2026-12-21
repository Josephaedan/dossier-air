// The end-to-end run's recording mode (`yarn test:e2e:record`, see
// docs/agents/pr-standard.md). Off by default, so `yarn test:e2e` and CI run at
// full speed. With E2E_RECORD=1, Playwright waits a moment after each action
// and records every spec on video, so the recording can be watched.

/** The pause after each browser action in recording mode. */
export const E2E_RECORD_SLOW_MO_MS = 500;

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
