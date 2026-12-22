"use client";

import Link from "next/link";
import { useState } from "react";

import { EntrySkillsChoice } from "@/components/documents/entry-skills-choice";
import { LinksChoice } from "@/components/documents/links-choice";
import { SectionOrderList, type SectionRow } from "@/components/documents/section-order-list";
import { Button, buttonClassName } from "@/components/ui/button";
import { CUSTOM_SECTION_FORMATS, type ProfileData } from "@/lib/profile";
import { resumeContent, sectionsWithContent } from "@/lib/resume-content";
import { arrangedSections, customKey, inSidebar, sectionHeading, sectionName, withHeading, withMoved, type SectionLayout } from "@/lib/resume-sections";
import { itemRows, type ResumeSelection } from "@/lib/resume-selection";

import { useProfileId } from "../profile/profile-id";
import { sectionHref } from "../profile/sections";

import { SectionItems, type ChangeSelection } from "./item-list";

/**
 * The Sections tab of the Base resume (#297): the same order as the Profile
 * page, and which sections are on resumes. Sections are made and deleted on
 * Profile (#338). A built-in section without content isn't listed. Applications
 * that haven't got their own order follow this one, until they're sent.
 */
export function SectionsPanel({
  profile,
  includeReferences,
  entrySkills,
  sections,
  sidebar,
  onChange,
  selection,
  onSelect,
}: {
  profile: ProfileData;
  includeReferences: boolean;
  /** Settings → "Show each entry's skills", which these resumes follow until they say otherwise (E36-3). */
  entrySkills: boolean;
  sections: SectionLayout;
  sidebar: boolean;
  onChange: (next: SectionLayout) => void;
  /** What's on the Base resume of each section (#88). */
  selection: ResumeSelection;
  onSelect: ChangeSelection;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const items = itemRows(profile, selection);
  const profileId = useProfileId();
  const { customSections } = profile;
  const customKeys = customSections.map((section) => customKey(section.id));
  const withContent = sectionsWithContent(resumeContent(profile, { includeReferences }));
  const customOf = (key: string) => customSections.find((section) => customKey(section.id) === key);

  /** "2 of 5 shown", once something in the section is hidden. */
  const countOf = (key: string) => {
    const rows = items[key] ?? [];
    const shown = rows.filter((entry) => !entry.hidden).length;
    return shown < rows.length && `${shown} of ${rows.length} shown`;
  };

  const row = (key: string): SectionRow => {
    const custom = customOf(key);
    const format = custom && CUSTOM_SECTION_FORMATS.find((entry) => entry.value === custom.format)!.label;
    const usual = sectionName(key, customSections);
    const name = sectionHeading(sections, key, usual);
    return {
      key,
      name,
      hint: [custom && (withContent.includes(key) ? format : `${format} · nothing to show yet`), countOf(key)].filter(Boolean).join(" · ") || undefined,
      // A section the user made is renamed on its page, for every resume.
      usual: custom ? undefined : usual,
      inSidebar: inSidebar(key, customSections),
    };
  };
  const listed = arrangedSections(sections.order, customKeys).filter((key) => withContent.includes(key) || customKeys.includes(key));
  const on = listed.filter((key) => !sections.off.includes(key)).map(row);
  const off = listed.filter((key) => sections.off.includes(key)).map(row);

  const editLink = ({ key, name }: SectionRow) =>
    customOf(key) && (
      <Link href={sectionHref(key as `custom:${string}`, profileId)} className={buttonClassName("text", "sm")}>
        Edit <span className="sr-only">{name}</span>
      </Link>
    );

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-pretty text-muted">
        Drag sections into the order you want: it&apos;s the same order as on your{" "}
        <Link href="/profile" className="font-medium text-ink underline underline-offset-2">
          Profile
        </Link>
        . Remove takes one off your resumes and keeps what&apos;s in it. New applications start like this, and resumes you&apos;ve sent stay as they were sent. What
        you hide or move inside a section only changes this resume.
      </p>
      {on.length === 0 && off.length === 0 && <p className="text-sm text-muted">Sections show up here as you fill in your profile.</p>}
      <SectionOrderList
        rows={on}
        sidebar={sidebar}
        onMove={(keys) => onChange({ ...sections, order: withMoved(sections.order, keys) })}
        onRemove={(key) => onChange({ ...sections, off: [...sections.off, key] })}
        onRename={(key, title) => onChange(withHeading(sections, key, title))}
        actions={(entry) => {
          const choose = (items[entry.key] ?? []).length > 0 && (
            <Button variant="text" size="sm" aria-expanded={open === entry.key} onClick={() => setOpen(open === entry.key ? null : entry.key)}>
              <span>
                Choose what&apos;s in <span className="sr-only">{entry.name}</span>
                <span aria-hidden>it</span>
              </span>
            </Button>
          );
          const edit = editLink(entry);
          return choose || edit ? (
            <>
              {choose}
              {edit}
            </>
          ) : null;
        }}
        details={(entry) => open === entry.key && <SectionItems section={entry.key} name={entry.name} rows={items[entry.key] ?? []} profile={profile} selection={selection} onChange={onSelect} />}
      />
      <Link href={sectionHref("new", profileId)} className={buttonClassName("secondary", "sm", "self-start")}>
        Add a section on your Profile
      </Link>
      <EntrySkillsChoice checked={sections.entrySkills ?? entrySkills} onChange={(shown) => onChange({ ...sections, entrySkills: shown })} />
      {profile.basics.links.length > 0 && <LinksChoice value={sections.links} onChange={(links) => onChange({ ...sections, links })} />}
      {off.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-label text-muted">Not on your resumes</p>
          <ul className="flex flex-col gap-1.5">
            {off.map((entry) => (
              <li key={entry.key} className="flex flex-col rounded-control border border-dashed border-line-card py-1 pr-1.5 pl-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm text-muted">{entry.name}</span>
                  <Button variant="text" size="sm" onClick={() => onChange({ ...sections, off: sections.off.filter((key) => key !== entry.key) })}>
                    Put back <span className="sr-only">{entry.name}</span>
                  </Button>
                </div>
                {customOf(entry.key) && <div className="flex items-center gap-1">{editLink(entry)}</div>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
