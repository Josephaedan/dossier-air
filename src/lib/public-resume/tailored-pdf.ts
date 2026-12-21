import "server-only";

import type { PaperSize } from "@/generated/prisma/enums";
import type { Unit } from "@/lib/application-data";
import { blobStore } from "@/lib/blob-store";
import type { ProfileData } from "@/lib/profile";
import type { SectionLayout } from "@/lib/resume-sections";
import type { ThemeData } from "@/lib/themes";

// Short-lived storage for a Visitor's Tailored resume (#16, ADR-0008, ADR-0009).
// Kept separate from src/lib/pdf/render.ts so the download route and print page
// never pull Chromium into their serverless bundles.

/** How long a rendered tailored PDF stays downloadable by its link. */
export const TAILORED_PDF_HOLD_MS = 30 * 60_000;

const PREFIX = "public-tailored/";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const snapshotPath = (id: string) => `${PREFIX}${id}.json`;
const pdfPath = (id: string) => `${PREFIX}${id}.pdf`;

/** Everything `/print/public-tailored/[id]` needs to draw the tailored resume, with Public fields already applied. */
export type TailoredSnapshot = {
  profile: ProfileData;
  units: Unit[];
  theme: ThemeData;
  paper: PaperSize;
  entrySkills: boolean;
  sections: SectionLayout;
  language: string | null;
};

/** Removes expired PDFs and orphaned render snapshots under `public-tailored/`. */
async function removeExpired(now: number): Promise<void> {
  const store = blobStore();
  for (const { pathname, uploadedAt } of await store.list(PREFIX)) {
    if (now - uploadedAt.getTime() >= TAILORED_PDF_HOLD_MS) await store.del(pathname);
  }
}

/** Saves the render snapshot for Chromium to read from `/print/public-tailored/[id]`. */
export async function saveTailoredSnapshot(id: string, snapshot: TailoredSnapshot): Promise<void> {
  if (!UUID.test(id)) throw new Error("Invalid tailored resume id.");
  await blobStore().put(snapshotPath(id), JSON.stringify(snapshot), { contentType: "application/json" });
}

/** Reads a render snapshot; null for an invalid or missing id. */
export async function readTailoredSnapshot(id: string): Promise<TailoredSnapshot | null> {
  if (!UUID.test(id)) return null;
  const bytes = await blobStore().get(snapshotPath(id));
  if (!bytes) return null;
  return JSON.parse(new TextDecoder().decode(bytes)) as TailoredSnapshot;
}

/** Removes a temporary render snapshot after rendering finishes. */
export async function deleteTailoredSnapshot(id: string): Promise<void> {
  if (!UUID.test(id)) return;
  await blobStore().del(snapshotPath(id));
}

/** Stores a rendered tailored PDF and sweeps expired blobs under `public-tailored/`. */
export async function holdTailoredPdf(id: string, pdf: Uint8Array, now = Date.now()): Promise<void> {
  if (!UUID.test(id)) throw new Error("Invalid tailored resume id.");
  await removeExpired(now);
  await blobStore().put(pdfPath(id), pdf, { contentType: "application/pdf" });
}

/** Reads a stored tailored PDF, or null when the id is invalid, missing, or expired. */
export async function readTailoredPdf(id: string, now = Date.now()): Promise<Uint8Array | null> {
  if (!UUID.test(id)) return null;
  const store = blobStore();
  const target = pdfPath(id);
  const [file] = await store.list(target);
  if (!file || file.pathname !== target || now - file.uploadedAt.getTime() >= TAILORED_PDF_HOLD_MS) return null;
  return store.get(target);
}
