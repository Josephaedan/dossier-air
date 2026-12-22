import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ResumeDocument } from "@/components/documents/resume-document";
import { DocumentKind } from "@/generated/prisma/enums";
import { printPublicTailoredPath } from "@/lib/pdf/pages";
import { verifyPrintAccess } from "@/lib/pdf/print-access";
import { printMetadata } from "@/lib/pdf/print-title";
import { readTailoredSnapshot } from "@/lib/public-resume/tailored-pdf";
import { printCss } from "@/lib/themes";

export async function generateMetadata({ params }: PageProps<"/print/public-tailored/[id]">): Promise<Metadata> {
  const { id } = await params;
  await verifyPrintAccess(printPublicTailoredPath(id));
  return printMetadata(DocumentKind.RESUME);
}

/**
 * A Visitor's Tailored resume on its own, for headless Chromium to print (#16):
 * rendered from its short-lived Blob snapshot in the Base resume's theme, with Public
 * fields applied and references excluded.
 */
export default async function PrintPublicTailoredResumePage({ params }: PageProps<"/print/public-tailored/[id]">) {
  const { id } = await params;
  await verifyPrintAccess(printPublicTailoredPath(id));
  const snapshot = await readTailoredSnapshot(id);
  if (!snapshot) notFound();

  return (
    <>
      <style>{printCss(snapshot.theme, snapshot.paper, 0)}</style>
      <ResumeDocument
        theme={snapshot.theme}
        profile={snapshot.profile}
        paper={snapshot.paper}
        units={snapshot.units}
        includeReferences={false}
        entrySkills={snapshot.entrySkills}
        sections={snapshot.sections}
        language={snapshot.language}
      />
    </>
  );
}
