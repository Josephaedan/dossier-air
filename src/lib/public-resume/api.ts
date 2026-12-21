import "server-only";

import { unstable_rethrow } from "next/navigation";
import { NextResponse } from "next/server";

import { logServerError } from "@/lib/log";
import { messages } from "@/lib/messages";
import { requestHost } from "@/lib/route";
import { loadSettings } from "@/lib/settings-data";

import { frameAncestorsPolicy } from "./framing";
import { publicProfileId } from "./profile";

// The Public resume's addresses (ADR-0009) are called by Visitors' browsers,
// from the Owner's own sites. Every one is made with publicApi(): while the
// Public resume is off it answers 404 as if it didn't exist, and it answers a
// browser only when its site is on the Owner's list (CORS), and no one else's.

/** The request headers a browser may send them with. */
const ALLOWED_HEADERS = "Content-Type";

type PublicHandler<Context = unknown> = (request: Request, context: Context) => Promise<Response>;

type PublicApiOptions = {
  /** HTTP methods this address accepts (in addition to OPTIONS). Defaults to `["GET"]`. */
  methods?: readonly string[];
  /**
   * For a PDF the embed shows in an iframe (#21): its answers say the Owner's
   * allowed sites may frame it (frame-ancestors, framing.ts). next.config.ts
   * leaves X-Frame-Options off these addresses; every other one is never framed.
   */
  frameable?: boolean;
};

/**
 * Whether a browser on `origin` may call: no Origin (a plain link, a download,
 * a script) always may, as may the deployment's own pages; any other site
 * must be on the Owner's list.
 */
function allowed(request: Request, origin: string | null, allowedOrigins: readonly string[]): boolean {
  if (origin === null) return true;
  if (allowedOrigins.includes(origin)) return true;
  try {
    return new URL(origin).host.toLowerCase() === requestHost(request.headers);
  } catch {
    return false;
  }
}

/** Wraps a public address's handler. Export the result as the allowed method(s) and as OPTIONS, for the browser's preflight. */
export function publicApi<Context = unknown>(
  handler: PublicHandler<Context>,
  options: PublicApiOptions = {},
): (request: Request, context: Context) => Promise<Response> {
  const allowedMethods = [...new Set([...(options.methods ?? ["GET"]), "OPTIONS"])].join(", ");
  return async (request, context) => {
    const settings = await loadSettings();
    // Off, or on with the Public profile deleted: nothing is given out, and never another profile's resume.
    if (!settings.publicResume || !(await publicProfileId(settings))) return new Response(null, { status: 404 });

    const origin = request.headers.get("origin");
    if (!allowed(request, origin, settings.publicOrigins)) return NextResponse.json({ error: messages.siteNotAllowed }, { status: 403, headers: { vary: "Origin" } });

    let response: Response;
    if (request.method === "OPTIONS") {
      response = new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-methods": allowedMethods,
          // Only what the addresses read, whatever the page asks to send.
          "access-control-allow-headers": ALLOWED_HEADERS,
          "access-control-max-age": "86400",
        },
      });
    } else {
      try {
        response = await handler(request, context);
      } catch (error) {
        unstable_rethrow(error);
        logServerError(`${request.method} ${new URL(request.url).pathname}`, error);
        response = NextResponse.json({ error: messages.unexpected }, { status: 500 });
      }
    }
    if (options.frameable) response.headers.set("content-security-policy", frameAncestorsPolicy(settings.publicOrigins));
    // A browser's answer depends on who asked, so caches keep one per site.
    response.headers.append("vary", "Origin");
    if (origin !== null && settings.publicOrigins.includes(origin)) response.headers.set("access-control-allow-origin", origin);
    return response;
  };
}
