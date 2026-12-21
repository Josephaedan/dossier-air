import { NextResponse } from "next/server";

import { isBackupName, readBackup } from "@/lib/backups";
import { contentDisposition } from "@/lib/file-name";
import { route } from "@/lib/route";

const NOT_FOUND = "That backup isn't here any more. Refresh Settings → Data and backups to see the ones there are.";

/** Hands over one backup from private Blob storage as a JSON file (issue #12), for Settings → Data and backups. */
export const GET = route<RouteContext<"/api/backups/[name]">>(async (_request, { params }) => {
  const { name } = await params;
  const text = isBackupName(name) ? await readBackup(name) : null;
  if (text === null) return NextResponse.json({ error: NOT_FOUND }, { status: 404 });
  return new Response(text, { headers: { "content-type": "application/json", "content-disposition": contentDisposition(name) } });
});
