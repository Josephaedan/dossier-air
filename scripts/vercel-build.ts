// The build command for Vercel (the `vercel-build` script in package.json).
// It runs the steps from scripts/deploy/build-plan.ts in order and stops at
// the first one that fails, so a failed migration fails the deployment.

import { spawnSync } from "node:child_process";

import { forPrismaCli } from "../src/lib/setup/connection";
import { blobConfigured, readSavedSetup } from "../src/lib/setup/saved-setup";

import { buildPlan } from "./deploy/build-plan";
import { stepFailureMessage } from "./deploy/step-failure";

/** The database chosen in onboarding (/setup), for a deployment without DATABASE_URL. */
async function savedDatabase(): Promise<Record<string, string>> {
  if (process.env.VERCEL_ENV !== "production" || process.env.DATABASE_URL || !blobConfigured()) return {};
  const saved = await readSavedSetup();
  if (!saved?.databaseUrl) {
    console.log("No database yet: open the deployment to set it up.");
    return {};
  }
  return { DATABASE_URL: saved.databaseUrl, DIRECT_URL: forPrismaCli(saved.directUrl ?? saved.databaseUrl) };
}

async function main(): Promise<void> {
  let plan;
  let database: Record<string, string>;
  try {
    // An unreadable store stops the build: going on would put new code on an old schema.
    database = await savedDatabase();
    plan = buildPlan({ ...process.env, ...database });
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
    return;
  }

  for (const step of plan) {
    console.log(`\n== ${step.label}`);
    const result = spawnSync("yarn", step.command, { stdio: "inherit", shell: true, env: step.database ? { ...process.env, ...database } : process.env });
    if (result.status !== 0) {
      console.error(stepFailureMessage(step.label, result));
      process.exitCode = result.status ?? 1;
      return;
    }
  }
}

void main();
