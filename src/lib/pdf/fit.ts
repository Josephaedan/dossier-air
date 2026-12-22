import { FIT_LEVELS } from "@/lib/themes";

import { countPdfPages } from "./pages";

/**
 * "Fit to one page" (public issue 69): renders the resume as it is, then
 * squeezed a step at a time until it fits, as the preview does. At its
 * tightest it may still run over; that last try is what's sent.
 */
export async function fittedRender<T>(render: (fit: number) => Promise<T>, pdfOf: (rendered: T) => Uint8Array, fitToPage: boolean): Promise<T> {
  let rendered = await render(0);
  for (let fit = 1; fitToPage && fit <= FIT_LEVELS && countPdfPages(pdfOf(rendered)) > 1; fit++) rendered = await render(fit);
  return rendered;
}

/** How far a print page was asked to squeeze, from its `?fit=`. */
export function fitLevel(value: string | string[] | undefined): number {
  const level = Number(typeof value === "string" ? value : 0);
  return Number.isInteger(level) && level > 0 ? Math.min(level, FIT_LEVELS) : 0;
}
