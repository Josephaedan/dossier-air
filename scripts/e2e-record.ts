// `yarn test:e2e:record <spec>`: runs Playwright in recording mode (see
// scripts/e2e-recording.ts and docs/agents/pr-standard.md), with the arguments
// passed on, for example `e2e/agent.spec.ts`.
import { spawnSync } from "node:child_process";

import { playwrightArgs } from "./e2e-recording";

const result = spawnSync("playwright", ["test", ...playwrightArgs(process.argv.slice(2))], {
  stdio: "inherit",
  // `playwright` is in node_modules/.bin, which yarn puts on PATH; the shell finds the .cmd on Windows.
  shell: true,
  env: { ...process.env, E2E_RECORD: "1" },
});
process.exit(result.status ?? 1);
