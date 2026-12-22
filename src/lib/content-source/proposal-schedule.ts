import "server-only";

import { loadGitHubContentAdapter } from "./load";
import { pushProposals, type PushOutcome } from "./proposals";

/**
 * The schedule's share of Proposed changes (#24, ADR-0003): sends what an edit's own push couldn't (GitHub was down,
 * the function was stopped), and finds out whether the pull request has been merged or closed, which a close
 * never tells Dossier Air, so the content comes back without anyone syncing. Does nothing without Git mode
 * or when there's nothing proposed and no pull request.
 */
export async function sendDueProposals(): Promise<PushOutcome> {
  const loaded = await loadGitHubContentAdapter();
  if (!loaded.ok) return { status: "off" };
  return pushProposals(loaded.adapter);
}
