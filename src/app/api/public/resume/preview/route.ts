import { publicApi } from "@/lib/public-resume/api";
import { latestResumePreview } from "@/lib/public-resume/latest";
import { queueLatestResume } from "@/lib/public-resume/queue";

// A PNG of the Latest resume's first page (#21), for the embed's thumbnail:
// rendered in the same Chromium page as the PDF and kept next to it in Blob
// storage. It follows the PDF's address in everything but the file: 404 while
// the Public resume is off, a browser script only from the Owner's allowed
// sites (an <img> sends no Origin, so any page may show it), and a Visitor
// who finds nothing stored queues a background render and is told to retry.
// The proxy lets it through without a session.

const handle = publicApi(async () => {
  const png = await latestResumePreview();
  if (!png) {
    await queueLatestResume({ visitor: true });
    return Response.json(
      { error: "The resume is being prepared. Try again in a moment." },
      { status: 503, headers: { "retry-after": "10", "cache-control": "no-store" } },
    );
  }
  return new Response(Buffer.from(png), {
    headers: {
      "content-type": "image/png",
      "cache-control": "public, max-age=60",
    },
  });
});

export const GET = handle;
export const OPTIONS = handle;
