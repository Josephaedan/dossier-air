"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import styles from "@/components/documents/document.module.css";
import { ResumeDocument } from "@/components/documents/resume-document";
import { Button } from "@/components/ui/button";
import type { PaperSize } from "@/generated/prisma/enums";
import type { ProfileData } from "@/lib/profile";
import { cutCandidates, recommendCuts, type CutCandidate, type FitCuts, type MeasuredPart } from "@/lib/resume-fit";
import type { SectionLayout } from "@/lib/resume-sections";
import { itemKeyOfUnit } from "@/lib/resume-selection";
import { FIT_LEVELS, PAGE_WIDTH, PAPER_SIZES, type ThemeData } from "@/lib/themes";

type Measured = { /** What each column runs over by, in page units. */ over: number[]; parts: MeasuredPart[]; lineHeight: number };

/** Room to spare when counting, in page units: a browser and its printer don't round alike. */
const MARGIN = 2;

/** How tall each column of a resume laid out on one endless page is, and each part in it; one page unit is a pixel. */
function measureResume(page: HTMLElement, paper: PaperSize): Measured {
  const style = getComputedStyle(page);
  const number = (name: string) => Number(style.getPropertyValue(name)) || 0;
  const { widthMm, heightMm } = PAPER_SIZES[paper];
  const end = page.getBoundingClientRect().top + (PAGE_WIDTH * heightMm) / widthMm - number("--pad-y") - MARGIN;
  const height = (element: Element) => element.getBoundingClientRect().height;
  const parts: MeasuredPart[] = [];
  const over = [...page.querySelectorAll(`.${styles.column}`)].map((column, index) => {
    for (const part of column.querySelectorAll<HTMLElement>("[data-unit]")) {
      const id = part.dataset.unit!;
      const unit = itemKeyOfUnit(id) ?? (id === "references" ? id : null);
      if (!unit) continue;
      const section = part.closest("section");
      // The last one of its section takes the heading along, and the gap above it.
      const alone = section?.querySelectorAll("[data-unit]").length === 1;
      const next = part.nextElementSibling;
      const gap = parseFloat(getComputedStyle(part).marginTop) || (next && parseFloat(getComputedStyle(next).marginTop)) || 0;
      parts.push({ unit, column: index, space: alone && section ? height(section) + number("--gap") : height(part) + gap });
      part.querySelectorAll("ul > li").forEach((line, bullet) => parts.push({ unit, bullet, column: index, space: height(line) }));
    }
    const bottom = column.lastElementChild?.getBoundingClientRect().bottom ?? 0;
    return Math.max(0, Math.ceil(bottom + (parseFloat(getComputedStyle(column).paddingBottom) || 0) - end));
  });
  return { over, parts, lineHeight: number("--font-size") * number("--line-height") };
}

/**
 * What to leave out of a Base resume that runs over one page at its tightest
 * (#88). It lays the resume out once more, out of sight and on one endless
 * page, where every part's height is the room it would free.
 */
export function FitHelp({ onCut, ...resume }: { theme: ThemeData; profile: ProfileData; paper: PaperSize; includeReferences: boolean; entrySkills: boolean; language: string | null; sections: SectionLayout; onCut: (cut: CutCandidate) => void }) {
  const { profile, paper } = resume;
  const holder = useRef<HTMLDivElement>(null);
  const [found, setFound] = useState<{ over: number; lineHeight: number; advice: FitCuts } | null>(null);

  // After every render, and once the fonts have loaded, as the preview measures itself.
  useLayoutEffect(() => {
    const page = holder.current?.querySelector("article");
    if (!page) return;
    const measure = () => {
      const { over, parts, lineHeight } = measureResume(page, paper);
      const next = { over: Math.max(0, ...over), lineHeight, advice: recommendCuts(over, cutCandidates(profile, parts, new Date())) };
      setFound((before) => (JSON.stringify(before) === JSON.stringify(next) ? before : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(page);
    return () => observer.disconnect();
  });

  return (
    <>
      {found && found.over > 0 && <FitAdvice {...found} onCut={onCut} />}
      <div aria-hidden inert className="invisible absolute size-0 overflow-hidden" style={{ "--u": "1px" } as CSSProperties}>
        <div ref={holder} className="w-[640px]">
          <ResumeDocument {...resume} fit={FIT_LEVELS} />
        </div>
      </div>
    </>
  );
}

const lines = (space: number, lineHeight: number) => {
  const count = Math.max(1, Math.round(space / lineHeight));
  return `${count} ${count === 1 ? "line" : "lines"}`;
};

/** How far the resume runs over, and what to leave out, each with "Hide". */
export function FitAdvice({ over, lineHeight, advice, onCut }: { over: number; lineHeight: number; advice: FitCuts; onCut: (cut: CutCandidate) => void }) {
  const { cuts, enough } = advice;
  return (
    <div role="note" className="flex flex-col gap-2 rounded-card border border-line-card bg-card px-4 py-3 text-meta">
      <p className="font-medium">About {lines(over, lineHeight)} over one page</p>
      <p className="text-pretty text-muted">
        {cuts.length === 0
          ? "There's nothing more to recommend. Shorten your summary or a role, or take a section off under Sections."
          : enough
            ? "Leave these out and it fits. They stay in your profile."
            : "Start with these. They stay in your profile. Even without all of these, it runs over. Shorten your summary or a role, or take a section off under Sections."}
      </p>
      {cuts.length > 0 && (
        <ul aria-label="Recommended to leave out" className="flex flex-col">
          {cuts.map((cut) => (
            <li key={cut.id} className="flex items-start justify-between gap-3 border-t border-line-card py-1.5">
              <span className="flex min-w-0 flex-col">
                <span className="line-clamp-2">{cut.label}</span>
                <span className="text-xs text-muted">
                  {cut.why} · frees about {lines(cut.space, lineHeight)}
                </span>
              </span>
              <Button variant="secondary" size="sm" className="flex-none" onClick={() => onCut(cut)}>
                Hide <span className="sr-only">{cut.label}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
