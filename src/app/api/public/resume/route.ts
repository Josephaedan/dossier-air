import { latestResumePdf } from "@/lib/public-resume/latest";
import { publicApi } from "@/lib/public-resume/api";
import { queueLatestResume } from "@/lib/public-resume/queue";

// The Latest resume (#15, ADR-0009): the PDF of the Public profile, rendered
// ahead of time and kept in Blob storage, so Visitors never wait for Chromium
// and a download costs nothing. It answers 404 while the Public resume is
// off, and a browser only from the Owner's allowed sites; the proxy lets it
// through without a session. The Owner's allowed sites may also show it in an
// iframe (#21), the only address besides the tailored PDF that can be framed.

const handle = publicApi(async () => {
  const pdf = await latestResumePdf();
  if (!pdf) {
    // Visitors never cause a render themselves: they ask for one in the background, and come back.
    await queueLatestResume({ visitor: true });
    return Response.json(
      { error: "The resume is being prepared. Try again in a moment." },
      { status: 503, headers: { "retry-after": "10", "cache-control": "no-store" } },
    );
  }
  return new Response(Buffer.from(pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": 'inline; filename="resume.pdf"',
      // A minute is short enough for a changed resume to show up soon, and long enough to spare the store.
      "cache-control": "public, max-age=60",
    },
  });
}, { frameable: true });

export const GET = handle;
export const OPTIONS = handle;
