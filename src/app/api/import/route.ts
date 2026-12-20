import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";

import { JobStatus } from "@/generated/prisma/enums";
import { blobStore } from "@/lib/blob-store";
import { writeBackup } from "@/lib/backups";
import { currentSummary, importExport, parseExport, summarizeExport } from "@/lib/data-import";
import { IMPORT_MAX_BYTES, IMPORT_TOO_BIG } from "@/lib/import-limits";
import { isStagedImport } from "@/lib/import-staging";
import { cancelJob } from "@/lib/jobs/runner";
import { prisma } from "@/lib/prisma";
import { route } from "@/lib/route";

/**
 * Restores from an export file (E10-6, SET-10), sent as the request body.
 * A route handler rather than a Server Action, whose body limit is 1 MB;
 * the proxy still caps bodies at 10 MB (see DEVELOPMENT.md). A bigger file is
 * uploaded to the private Blob store first (A9) and named here with `?blob=`.
 * `?preview=1` only reads the file and says what it would replace. Otherwise
 * the current data is backed up to the Blob store first, then replaced in one go.
 */
export const POST = route(async (request) => {
  const staged = request.nextUrl.searchParams.get("blob");
  let text: string;
  if (staged !== null) {
    if (!isStagedImport(staged)) return NextResponse.json({ error: "That isn't a staged import." }, { status: 400 });
    const bytes = await blobStore().get(staged);
    if (!bytes) return NextResponse.json({ error: "That upload isn't here any more. Choose the file again." }, { status: 404 });
    text = new TextDecoder().decode(bytes);
  } else {
    // Past the proxy's limit a body arrives cut off, so refuse it up front.
    if (Number(request.headers.get("content-length") ?? 0) > IMPORT_MAX_BYTES) {
      return NextResponse.json({ error: IMPORT_TOO_BIG }, { status: 413 });
    }
    text = await request.text();
  }
  const parsed = parseExport(text);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const incoming = summarizeExport(parsed.data);

  if (request.nextUrl.searchParams.get("preview") === "1") {
    return NextResponse.json({ incoming, current: await currentSummary(prisma), exportedAt: parsed.data.exportedAt });
  }

  // Work in progress would write into data that's about to be replaced.
  const unfinished = await prisma.job.findMany({ where: { status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } }, select: { id: true } });
  for (const job of unfinished) await cancelJob(job.id);

  const backup = await writeBackup("before-import");
  await importExport(prisma, parsed.data);
  if (staged !== null) await blobStore().del(staged);
  // An export from before 1.12 or 1.16 needs its backfills run once: see scripts/backfill-old-export.ts (DEVELOPMENT.md).
  revalidatePath("/", "layout");
  return NextResponse.json({ incoming, backup });
});
