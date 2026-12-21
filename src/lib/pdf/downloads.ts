import "server-only";

import { randomUUID } from "node:crypto";

import { blobStore } from "@/lib/blob-store";
import { contentDisposition } from "@/lib/file-name";

// Rendered PDFs waiting to be downloaded. The download button has the server
// render first, so it can say it's busy and show errors, then lets the
// browser fetch the file from its own link: a file made inside the page
// saved empty in Chrome and Edge on Windows when they asked where to save.
// Held a few minutes rather than once, in case a browser asks twice. They
// wait in the private Blob store, not in memory, because the request that
// fetches one can be served by another instance of the app (ADR-0008).

/** How long a rendered PDF waits for its download. */
export const HOLD_MS = 5 * 60_000;

const HELD = "held-pdfs/";
/** The ids `randomUUID()` makes; anything else never reaches the store. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Where a held PDF is stored: its id's folder, then its file name in base64url.
 * Not percent-encoded: the Blob API and its URLs don't round-trip %-escapes
 * (e2e/fake-blob.mts decodes them and misses the file).
 */
const heldPrefix = (id: string) => `${HELD}${id}/`;

/** Removes the PDFs held longer than HOLD_MS; each hold calls it. */
async function removeExpired(now: number): Promise<void> {
  const store = blobStore();
  for (const { pathname, uploadedAt } of await store.list(HELD)) {
    if (now - uploadedAt.getTime() >= HOLD_MS) await store.del(pathname);
  }
}

/** Keeps a rendered PDF for its download; returns the id to fetch it by. */
export async function holdPdf(pdf: Uint8Array, fileName: string, now = Date.now()): Promise<string> {
  await removeExpired(now);
  const id = randomUUID();
  await blobStore().put(`${heldPrefix(id)}${Buffer.from(fileName, "utf8").toString("base64url")}`, pdf, { contentType: "application/pdf" });
  return id;
}

/** A held PDF, or null once it has expired. */
export async function heldPdf(id: string, now = Date.now()): Promise<{ pdf: Uint8Array; fileName: string } | null> {
  if (!ID.test(id)) return null;
  const store = blobStore();
  const [file] = await store.list(heldPrefix(id));
  if (!file || now - file.uploadedAt.getTime() >= HOLD_MS) return null;
  const pdf = await store.get(file.pathname);
  if (!pdf) return null;
  return { pdf, fileName: Buffer.from(file.pathname.slice(heldPrefix(id).length), "base64url").toString("utf8") };
}

/** A PDF as a download named `fileName`. */
export function pdfDownload(pdf: Uint8Array, fileName: string): Response {
  return new Response(Buffer.from(pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": contentDisposition(fileName),
    },
  });
}
