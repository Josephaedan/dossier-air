import { publicOrigin } from "@/lib/google/origin";
import { publicApi } from "@/lib/public-resume/api";
import { buildEmbedScript } from "@/lib/public-resume/embed-script";

// Self-contained Public resume embed script (#21, ADR-0009). Answers 404 while
// the Public resume is off and enforces Allowed sites CORS when called with an
// Origin header.

const handle = publicApi(async (request) => {
  const script = buildEmbedScript(publicOrigin(request));
  return new Response(script, {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  });
});

export const GET = handle;
export const OPTIONS = handle;
