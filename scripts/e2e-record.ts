// `yarn test:e2e:record <spec>`: runs Playwright in recording mode (see
// scripts/e2e-recording.ts and docs/agents/pr-standard.md), with the arguments
// passed on, for example `e2e/agent.spec.ts`.
import { spawnSync } from "node:child_process";

// yarn may pass a leading `--` through; Playwright doesn't want it.
const args = process.argv.slice(2).filter((arg, index) => !(index === 0 && arg === "--"));
// Paced tests take far longer than the default per-test timeout, so allow 15 minutes unless one is given.
if (!args.some((arg) => arg.startsWith("--timeout"))) args.unshift("--timeout=900000");

const result = spawnSync("playwright", ["test", ...args], {
  stdio: "inherit",
  // `playwright` is in node_modules/.bin, which yarn puts on PATH; the shell finds the .cmd on Windows.
  shell: true,
  env: { ...process.env, E2E_RECORD: "1" },
});
process.exit(result.status ?? 1);
