import "server-only";

import { checkBotId } from "botid/server";

import { env } from "@/lib/env";

// Vercel BotID guard for Visitor tailoring (#17, ADR-0009). Outside Vercel,
// only Next.js missing-request-scope errors are allowed through so local
// tests and scripts keep working; on Vercel, errors always propagate.

export const BOT_REJECTED_MESSAGE = "Automated requests aren't allowed. Try again from a regular browser.";

export type BotCheckResult = { ok: true } | { ok: false; error: string };

function isOutsideRequestScope(error: unknown): boolean {
  return error instanceof Error && /outside a request scope/i.test(error.message);
}

/**
 * Checks whether a Visitor tailoring request appears automated using Vercel BotID.
 */
export async function verifyVisitorBot(request: Request): Promise<BotCheckResult> {
  void request;
  let verification: Awaited<ReturnType<typeof checkBotId>>;
  try {
    verification = await checkBotId();
  } catch (error) {
    if (!env.VERCEL && isOutsideRequestScope(error)) return { ok: true };
    throw error;
  }

  if (verification.isBot && !verification.isVerifiedBot) {
    return { ok: false, error: BOT_REJECTED_MESSAGE };
  }
  return { ok: true };
}
