import "server-only";

import { NextResponse } from "next/server";

import { env } from "@/lib/env";
import { logServerError } from "@/lib/log";

import { scheduleCallAllowed } from "./secret";

const NO_STORE = { "cache-control": "no-store" };

/**
 * A schedule endpoint (ADR-0003): refuses a call without the CRON_SECRET,
 * then runs `work`, which does whatever is due and nothing else. Each kind
 * of work checks for itself whether it's due, so a call that's late, repeated
 * or the first of the day does the right amount. GET for Vercel's crons,
 * POST for the GitHub Actions workflow; both do the same.
 */
export function scheduleRoute<T>(kind: string, work: () => Promise<T>) {
  return async (request: Request) => {
    if (!scheduleCallAllowed(request.headers.get("authorization"), env.CRON_SECRET)) {
      return NextResponse.json(
        { ok: false, error: "Send the CRON_SECRET as a bearer token: Authorization: Bearer <secret>." },
        { status: 401, headers: NO_STORE },
      );
    }
    try {
      const result = await work();
      return NextResponse.json({ ok: true, kind, result }, { headers: NO_STORE });
    } catch (error) {
      logServerError(`schedule ${kind}`, error);
      return NextResponse.json({ ok: false, kind, error: "The scheduled work failed. Its log has the reason." }, { status: 500, headers: NO_STORE });
    }
  };
}
