import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { NextResponse } from "next/server";

import { isStagedImport, STAGED_IMPORT_MAX_BYTES } from "@/lib/import-staging";
import { route } from "@/lib/route";

/**
 * Lets the browser upload an import straight to the private Blob store (A9),
 * for files too big for a request body. This route only issues the upload
 * token, and only for a path an import can have.
 */
export const POST = route(async (request) => {
  const body = (await request.json()) as HandleUploadBody;
  try {
    const result = await handleUpload({
      request,
      body,
      onBeforeGenerateToken: async (pathname) => {
        if (!isStagedImport(pathname)) throw new Error("Only an import can be uploaded here.");
        return { allowedContentTypes: ["application/json"], maximumSizeInBytes: STAGED_IMPORT_MAX_BYTES, addRandomSuffix: false };
      },
      onUploadCompleted: async () => {},
    });
    return NextResponse.json(result);
  } catch (error) {
    // The one error this route raises on purpose: a path that isn't an import.
    if (error instanceof Error && error.message === "Only an import can be uploaded here.") {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
});
