import "server-only";

import { blobStore } from "@/lib/blob-store";
import { PRINT_PUBLIC_PATH } from "@/lib/pdf/pages";
import { renderPdf } from "@/lib/pdf/render";
import { loadSettings, saveSettings } from "@/lib/settings-data";

// The Latest resume is rendered ahead of time and kept in the private Blob
// store (ADR-0008, ADR-0009), so Visitors never wait for Chromium to start and
// a download costs nothing but a read.

/** Where the Latest resume's PDF is kept. */
export const LATEST_RESUME_PATH = "public/latest-resume.pdf";

/** Renders the Latest resume from the Public resume's settings as they are now, and keeps it in place of the last one. */
export async function renderLatestResume(): Promise<Uint8Array> {
  const pdf = await renderPdf(PRINT_PUBLIC_PATH);
  await blobStore().put(LATEST_RESUME_PATH, pdf, { contentType: "application/pdf" });
  await saveSettings({ latestResumeRenderedAt: new Date().toISOString() });
  return pdf;
}

/** Removes the stored Latest resume, so nothing of it stays while it can't be trusted or the Public resume is off. */
export async function removeLatestResume(): Promise<void> {
  await blobStore().del(LATEST_RESUME_PATH);
  await saveSettings({ latestResumeRenderedAt: null });
}

/**
 * The stored Latest resume, or null while the Public resume is off. When it's
 * on and nothing is stored (a render that failed, or storage that was
 * emptied), it's rendered now, so the next request finds it.
 */
export async function latestResumePdf(): Promise<Uint8Array | null> {
  if (!(await loadSettings()).publicResume) return null;
  return (await blobStore().get(LATEST_RESUME_PATH)) ?? renderLatestResume();
}
