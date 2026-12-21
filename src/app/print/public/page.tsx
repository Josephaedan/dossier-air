import type { Metadata } from "next";

import { ResumeDocument } from "@/components/documents/resume-document";
import { DocumentKind } from "@/generated/prisma/enums";
import { PRINT_PUBLIC_PATH } from "@/lib/pdf/pages";
import { verifyPrintAccess } from "@/lib/pdf/print-access";
import { printMetadata } from "@/lib/pdf/print-title";
import { loadPublicResumeDocument } from "@/lib/public-resume/document";
import { printCss } from "@/lib/themes";

export async function generateMetadata(): Promise<Metadata> {
  await verifyPrintAccess(PRINT_PUBLIC_PATH);
  return printMetadata(DocumentKind.RESUME);
}

/**
 * The Latest resume on its own, for the PDF renderer to print and store
 * ahead of time (#15): the Public profile, its Public fields and the Visitor
 * theme, whatever the Owner's Base resume looks like.
 */
export default async function PrintPublicResumePage() {
  await verifyPrintAccess(PRINT_PUBLIC_PATH);
  const { theme, paper, profile, ...options } = await loadPublicResumeDocument();

  return (
    <>
      <style>{printCss(theme, paper, 0)}</style>
      <ResumeDocument theme={theme} profile={profile} paper={paper} {...options} />
    </>
  );
}
