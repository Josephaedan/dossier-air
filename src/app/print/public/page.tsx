import type { Metadata } from "next";

import { ResumeDocument } from "@/components/documents/resume-document";
import { DocumentKind } from "@/generated/prisma/enums";
import { fitLevel } from "@/lib/pdf/fit";
import { printPublicPath } from "@/lib/pdf/pages";
import { verifyPrintAccess } from "@/lib/pdf/print-access";
import { printMetadata } from "@/lib/pdf/print-title";
import { loadPublicResumeDocument } from "@/lib/public-resume/document";
import { printCss } from "@/lib/themes";

export async function generateMetadata({ searchParams }: PageProps<"/print/public">): Promise<Metadata> {
  await verifyPrintAccess(printPublicPath(fitLevel((await searchParams).fit)));
  return printMetadata(DocumentKind.RESUME);
}

/**
 * The Latest resume on its own, for the PDF renderer to print and store
 * ahead of time (#15): the Public profile's Base resume (#88), with only its
 * Public fields. `?fit=` squeezes it, as on /print/base.
 */
export default async function PrintPublicResumePage({ searchParams }: PageProps<"/print/public">) {
  const fit = fitLevel((await searchParams).fit);
  await verifyPrintAccess(printPublicPath(fit));
  const { theme, paper, profile, ...options } = await loadPublicResumeDocument();

  return (
    <>
      <style>{printCss(theme, paper, fit)}</style>
      <ResumeDocument theme={theme} profile={profile} paper={paper} fit={fit} {...options} />
    </>
  );
}
