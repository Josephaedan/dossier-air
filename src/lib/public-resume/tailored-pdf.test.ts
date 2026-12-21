import { beforeEach, describe, expect, it } from "vitest";

import { PaperSize } from "@/generated/prisma/enums";
import { DEFAULT_SECTION_LAYOUT } from "@/lib/resume-sections";
import { BUILT_IN_THEMES } from "@/lib/themes";
import { demoProfile } from "@/lib/demo-profile";
import { testBlobStore } from "@/test/blob";

import {
  deleteTailoredSnapshot,
  holdTailoredPdf,
  readTailoredPdf,
  readTailoredSnapshot,
  saveTailoredSnapshot,
  TAILORED_PDF_HOLD_MS,
  type TailoredSnapshot,
} from "./tailored-pdf";

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";

const snapshot = (): TailoredSnapshot => ({
  profile: demoProfile(),
  units: [{ id: "summary", label: "Summary", text: "Tailored summary." }],
  theme: BUILT_IN_THEMES[0],
  paper: PaperSize.A4,
  entrySkills: true,
  sections: DEFAULT_SECTION_LAYOUT,
  language: "English",
});

beforeEach(() => {
  testBlobStore.clear();
});

describe("tailored PDF blob helpers", () => {
  it("round-trips and deletes a temporary render snapshot", async () => {
    await saveTailoredSnapshot(ID, snapshot());
    expect(await readTailoredSnapshot(ID)).toEqual(snapshot());
    await deleteTailoredSnapshot(ID);
    expect(await readTailoredSnapshot(ID)).toBeNull();
  });

  it("ignores invalid ids on reads/deletes and rejects them on writes without touching storage", async () => {
    expect(await readTailoredSnapshot("../secret")).toBeNull();
    expect(await readTailoredPdf("not-a-uuid")).toBeNull();
    await deleteTailoredSnapshot("../secret");
    await expect(saveTailoredSnapshot("../secret", snapshot())).rejects.toThrow(/invalid/i);
    await expect(holdTailoredPdf("not-a-uuid", new TextEncoder().encode("%PDF-1.7"))).rejects.toThrow(/invalid/i);
    expect(testBlobStore.pathnames("public-tailored/")).toEqual([]);
  });

  it("holds a rendered PDF, serves it until expiry, and cleans up expired entries on the next hold", async () => {
    const start = Date.now();
    await holdTailoredPdf(ID, new TextEncoder().encode("%PDF-1.7 tailored"), start);

    const bytes = await readTailoredPdf(ID, start + TAILORED_PDF_HOLD_MS - 1000);
    expect(bytes).not.toBeNull();
    expect(new TextDecoder().decode(bytes!)).toBe("%PDF-1.7 tailored");

    // Expired reads return null.
    expect(await readTailoredPdf(ID, start + TAILORED_PDF_HOLD_MS + 1000)).toBeNull();

    // Holding a newer PDF sweeps expired blobs (both old PDFs and stale snapshots).
    await saveTailoredSnapshot("33333333-3333-4333-8333-333333333333", snapshot());
    testBlobStore.setUploadedAt(`public-tailored/${ID}.pdf`, new Date(start));
    testBlobStore.setUploadedAt("public-tailored/33333333-3333-4333-8333-333333333333.json", new Date(start));

    await holdTailoredPdf(OTHER_ID, new TextEncoder().encode("%PDF-1.7 fresh"), start + TAILORED_PDF_HOLD_MS + 1000);
    expect(testBlobStore.pathnames("public-tailored/")).toEqual([`public-tailored/${OTHER_ID}.pdf`]);
  });
});
