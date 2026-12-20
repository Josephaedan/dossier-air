// Runs, once, the data backfills for a database filled from an export made
// before upstream 1.12 or 1.16, and the one-time moves from before E22–E32.
// They used to run at every start (A5); now only an old export needs them:
//
//   DATABASE_URL=postgresql://… yarn backfill-old-export
//
// Each one is safe to run again: it only changes what still needs it. Run it
// after importing an old export, then once more to see it has nothing left.
// It runs on Node 24, as the image does, and loads the app's server modules
// through scripts/server-only-stub.mjs.

import { prisma } from "../src/lib/prisma";
import { freezeSentApplications, keepSentLinksAsAddresses } from "../src/lib/frozen-copy";
import { moveJobSettings } from "../src/lib/job-search/config";
import { movePastSearches, fillMatchKeys } from "../src/lib/library";
import { fillCandidateCoverage } from "../src/lib/agent/fill-coverage";
import { moveAgentFinds } from "../src/lib/agent/move-in";

async function main() {
  // 1.12: applications sent before it keep what they show now (#299).
  const frozen = await freezeSentApplications();
  // 1.16: resumes sent before it keep showing their links as addresses (E36-2).
  const links = await keepSentLinksAsAddresses();
  const settings = await moveJobSettings();
  const searches = await movePastSearches();
  await fillMatchKeys();
  const coverage = await fillCandidateCoverage();
  const finds = await moveAgentFinds();
  console.log(
    `Backfills done: ${frozen} sent applications frozen, ${links} resumes' links kept as addresses, ` +
      `job settings moved: ${settings ? "yes" : "no"}, ${searches} past searches moved, ` +
      `${coverage} agent candidates got coverage, ${finds} agent finds moved.`,
  );
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
