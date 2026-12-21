// The build command for Vercel (the `vercel-build` script in package.json).
// It runs the steps from scripts/deploy/build-plan.ts in order and stops at
// the first one that fails, so a failed migration fails the deployment.

import { spawnSync } from "node:child_process";

import { buildPlan } from "./deploy/build-plan";
import { stepFailureMessage } from "./deploy/step-failure";

function main(): void {
  let plan;
  try {
    plan = buildPlan(process.env);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
    return;
  }

  for (const step of plan) {
    console.log(`\n== ${step.label}`);
    const result = spawnSync("yarn", step.command, { stdio: "inherit", shell: true, env: process.env });
    if (result.status !== 0) {
      console.error(stepFailureMessage(step.label, result));
      process.exitCode = result.status ?? 1;
      return;
    }
  }
}

main();
