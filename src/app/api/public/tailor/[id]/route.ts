import { publicApi } from "@/lib/public-resume/api";
import { readTailoredPdf } from "@/lib/public-resume/tailored-pdf";

// Serves a Visitor's rendered Tailored resume PDF (#16, ADR-0009) without a
// session, backed by private Blob storage. Goes through publicApi(), so it
// answers 404 while the Public resume is off or the Public profile is deleted,
// and respects the Owner's allowed sites (CORS).

const handle = publicApi(async (_request, { params }: RouteContext<"/api/public/tailor/[id]">) => {
  const pdf = await readTailoredPdf((await params).id);
  if (!pdf) {
    return Response.json(
      { error: "This tailored resume is no longer available." },
      { status: 404, headers: { "cache-control": "no-store" } },
    );
  }
  return new Response(Buffer.from(pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": 'inline; filename="resume.pdf"',
      "cache-control": "private, no-store",
    },
  });
}, { frameable: true });

export const GET = handle;
export const OPTIONS = handle;
