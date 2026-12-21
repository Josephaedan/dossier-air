import { createHash } from "node:crypto";

import { publicOrigin } from "@/lib/google/origin";
import { publicApi } from "@/lib/public-resume/api";
import { buildEmbedScript } from "@/lib/public-resume/embed-script";
import { loadSettings } from "@/lib/settings-data";

// Self-contained Public resume embed script (#21, ADR-0009). Answers 404 while
// the Public resume is off and enforces Allowed sites CORS when called with an
// Origin header. It carries the Owner's saved appearance (Match my site, or a
// Custom look), so a change reaches visitors within a minute: browsers keep it
// for 60 seconds, then ask again with the ETag and get a bare 304 while nothing changed.

const CACHE_CONTROL = "public, max-age=60, must-revalidate";

/** Whether the request's If-None-Match names this tag; a proxy may have made it weak or listed several. */
function matches(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((candidate) => candidate.trim().replace(/^W\//, "") === etag);
}

const handle = publicApi(async (request) => {
  const { embedAppearance } = await loadSettings();
  const script = buildEmbedScript(publicOrigin(request), embedAppearance);
  const etag = `"${createHash("sha256").update(script).digest("base64url").slice(0, 27)}"`;
  const headers = { "cache-control": CACHE_CONTROL, etag };
  if (matches(request.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
  return new Response(script, { headers: { ...headers, "content-type": "application/javascript; charset=utf-8" } });
});

export const GET = handle;
export const OPTIONS = handle;
