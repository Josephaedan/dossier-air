// The end-to-end run's recording mode (`yarn test:e2e:record`, see
// docs/agents/pr-standard.md). Off by default, so `yarn test:e2e` and CI run at
// full speed. The one place that reads E2E_RECORD: with it set, Playwright
// paces each action (slowMo), every spec is recorded on video, and the specs
// that import e2e/record.ts hold the screen after each step.

export const E2E_RECORD_SLOW_MO_MS = 500;
export const E2E_RECORD_HOLD_MS = 300;

export type RecordingSettings = {
  /** How long to hold after each step, in milliseconds (0 when not recording). */
  holdMs: number;
  /** Playwright `use` options for the run (launchOptions and video), or none when not recording. */
  use: { launchOptions?: { slowMo: number }; video?: "on" };
};

/** All the record-mode settings, from the environment; off unless E2E_RECORD is set. */
export function e2eRecordingSettings(env: Record<string, string | undefined>): RecordingSettings {
  if (!env.E2E_RECORD) return { holdMs: 0, use: {} };
  return {
    holdMs: E2E_RECORD_HOLD_MS,
    use: { launchOptions: { slowMo: E2E_RECORD_SLOW_MO_MS }, video: "on" },
  };
}

/** The arguments for `playwright test`: what the command line gave, without a `--` that yarn passes through first. */
export function playwrightArgs(argv: string[]): string[] {
  return argv.length > 0 && argv[0] === "--" ? argv.slice(1) : argv;
}
