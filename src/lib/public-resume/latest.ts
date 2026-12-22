import "server-only";

import { blobStore } from "@/lib/blob-store";
import { fittedRender } from "@/lib/pdf/fit";
import { printPublicPath } from "@/lib/pdf/pages";
import { renderPdfWithPreview } from "@/lib/pdf/render";
import { loadProfileSettings } from "@/lib/profiles";
import { loadSettings, saveSettings } from "@/lib/settings-data";

import { publicProfileId } from "./profile";

// The Latest resume is rendered ahead of time and kept in the private Blob
// store (ADR-0008, ADR-0009), so Visitors never wait for Chromium to start and
// a download costs nothing but a read. Visitors never cause a render: the
// Owner's changes do, in the request that makes them (settings) or in a
// background job (edits to the profile, render-job.ts).

/** Where the Latest resume's PDF is kept. */
export const LATEST_RESUME_PATH = "public/latest-resume.pdf";

/**
 * Where a PNG of the Latest resume's first page is kept (#21), rendered in
 * the same Chromium page as the PDF, for the embed to show as a thumbnail.
 * Like the PDF it shows the Public fields, so it's replaced and removed with it.
 */
export const LATEST_RESUME_PREVIEW_PATH = "public/latest-resume.png";

/** Keeps a rendered PDF, and the picture of its first page, in place of the last ones. With no picture (null) an old one doesn't stay. */
export async function storeLatestResume({ pdf, preview }: { pdf: Uint8Array; preview: Uint8Array | null }): Promise<void> {
  await blobStore().put(LATEST_RESUME_PATH, pdf, { contentType: "application/pdf" });
  if (preview) await blobStore().put(LATEST_RESUME_PREVIEW_PATH, preview, { contentType: "image/png" });
  else await blobStore().del(LATEST_RESUME_PREVIEW_PATH);
  await saveSettings({ latestResumeRenderedAt: new Date().toISOString() });
}

/** Prints the Latest resume, squeezed to one page as the Base resume is, unless that's off (#88). */
export async function printLatestResume(): Promise<{ pdf: Uint8Array; preview: Uint8Array | null }> {
  const { fitBaseResume } = await loadProfileSettings(await publicProfileId(await loadSettings()));
  return fittedRender((fit) => renderPdfWithPreview(printPublicPath(fit)), ({ pdf }) => pdf, fitBaseResume);
}

/** Renders the Latest resume from the Public resume's settings as they are now, and keeps it in place of the last one. */
export async function renderLatestResume(): Promise<void> {
  await storeLatestResume(await printLatestResume());
}

/** Removes the stored Latest resume, so nothing of it stays while it can't be trusted or the Public resume is off. */
export async function removeLatestResume(): Promise<void> {
  await Promise.all([blobStore().del(LATEST_RESUME_PATH), blobStore().del(LATEST_RESUME_PREVIEW_PATH)]);
  await saveSettings({ latestResumeRenderedAt: null });
}

/** The stored Latest resume; null while the Public resume is off or nothing is stored (yet). */
export async function latestResumePdf(): Promise<Uint8Array | null> {
  if (!(await loadSettings()).publicResume) return null;
  return blobStore().get(LATEST_RESUME_PATH);
}

/** The stored picture of the Latest resume's first page; null while the Public resume is off or nothing is stored (yet). */
export async function latestResumePreview(): Promise<Uint8Array | null> {
  if (!(await loadSettings()).publicResume) return null;
  return blobStore().get(LATEST_RESUME_PREVIEW_PATH);
}
