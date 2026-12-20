import { NextResponse } from "next/server";

import { blobStore } from "@/lib/blob-store";
import { contentDisposition } from "@/lib/file-name";
import { getJob } from "@/lib/jobs/runner";
import { downloadPath, zipPdfsJob } from "@/lib/jobs/zip-pdfs";
import { route } from "@/lib/route";

const GONE = "That download isn't here any more. Start a new one from Settings → Data and backups.";

/** Hands over a finished "Download all PDFs" zip (E10-5) once, then removes it from the private Blob store. */
export const GET = route<RouteContext<"/api/downloads/[id]">>(async (_request, { params }) => {
  const { id } = await params;
  const job = await getJob(id);
  const result = job?.type === zipPdfsJob.type && job.status === "DONE" ? zipPdfsJob.result.safeParse(job.result) : null;
  if (!result?.success) return NextResponse.json({ error: GONE }, { status: 404 });

  const store = blobStore();
  const pathname = downloadPath(result.data.file);
  const zip = await store.get(pathname);
  if (!zip) return NextResponse.json({ error: GONE }, { status: 410 });
  await store.del(pathname);
  return new Response(new Blob([new Uint8Array(zip)]), {
    headers: { "content-type": "application/zip", "content-disposition": contentDisposition(result.data.fileName) },
  });
});
