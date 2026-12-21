import { latestResumePdf } from "@/lib/public-resume/latest";
import { publicApi } from "@/lib/public-resume/api";

// The Latest resume (#15, ADR-0009): the PDF of the Public profile, rendered
// ahead of time and kept in Blob storage, so Visitors never wait for Chromium
// and a download costs nothing. It answers 404 while the Public resume is
// off, and a browser only from the Owner's allowed sites; the proxy lets it
// through without a session.

const handle = publicApi(async () => {
  const pdf = await latestResumePdf();
  if (!pdf) return new Response(null, { status: 404 });
  return new Response(Buffer.from(pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": 'inline; filename="resume.pdf"',
      // A minute is short enough for a changed resume to show up soon, and long enough to spare the store.
      "cache-control": "public, max-age=60",
    },
  });
});

export const GET = handle;
export const OPTIONS = handle;
