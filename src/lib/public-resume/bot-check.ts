import "server-only";

import { checkBotId } from "botid/server";

import { onVercel } from "@/lib/pdf/browser-launch";

// Vercel BotID guard for Visitor tailoring (#17, ADR-0009). BotID only runs
// on Vercel: elsewhere, checkBotId() throws a missing x-vercel-oidc-token
// error in production builds. On Vercel, every bot (verified or not) is turned
// away and upstream errors always propagate.

export const BOT_REJECTED_MESSAGE = "Automated requests aren't allowed. Try again from a regular browser.";

export type BotCheckResult = { ok: true } | { ok: false; error: string };

/**
 * Checks whether a Visitor tailoring request appears automated using Vercel BotID.
 */
export async function verifyVisitorBot(): Promise<BotCheckResult> {
  if (!onVercel()) return { ok: true };

  const verification = await checkBotId();
  if (verification.isBot) {
    return { ok: false, error: BOT_REJECTED_MESSAGE };
  }
  return { ok: true };
}
