import "server-only";

import type { PrismaClient } from "@/generated/prisma/client";
import { citationText } from "@/lib/citation";
import { formatDateRange, formatMonthYear, sameName } from "@/lib/profile";
import type { ImportedProfile } from "@/lib/profile-import";
import { profileSettingsFrom } from "@/lib/profile-settings";

// What a resume import would change in a profile (D2): the preview compares the
// reading with the chosen profile, entry by entry, before the Owner merges or
// replaces. The comparison follows what the merge does (profile-import-apply):
// an entry is matched the way the merge matches it, and a field the resume
// leaves blank keeps what's in the profile, so it isn't a change.

export type FieldChange = { label: string; before: string; after: string };
export type EntryChange = { title: string; fields: FieldChange[] };
export type SectionChanges = {
  /** Entries the resume has and the profile doesn't: the merge adds them. */
  added: string[];
  /** Entries both have, with the fields the resume says differently. */
  changed: EntryChange[];
  /** Entries the profile has and the resume doesn't: kept by a merge, removed by a replace. */
  missing: string[];
  /**
   * Entries both have, with the fields the profile fills and the resume leaves
   * blank: a merge keeps them, a replace starts the entry again from the resume,
   * so they go ("after" is empty).
   */
  cleared: EntryChange[];
  /** A new entry beside one the resume lacks that looks like the same thing renamed (a new title at the same company): a merge keeps both. */
  related: { added: string; missing: string }[];
};
export type ImportChanges = {
  experience: SectionChanges;
  projects: SectionChanges;
  education: SectionChanges;
  certifications: SectionChanges;
  publications: SectionChanges;
  references: SectionChanges;
  /** What else a replace clears, beyond the entries (the merge keeps all of it). */
  replaceAlso: {
    /** The profile's headline and summary, when the resume gives none to put in their place; "" when there's nothing to lose. */
    headline: string;
    summary: string;
    /** The profile's skills the resume doesn't list. */
    skills: string[];
    /** The sections ordered by hand, which a replace orders by date again. */
    order: string[];
  };
};

type Spec<E> = {
  /** The entry's name in the preview, as the profile or the resume has it. */
  title: (entry: E) => string;
  /** Whether a resume entry and a profile entry are the same one (as the merge decides). */
  same: (resume: E, profile: E) => boolean;
  /** Each field the merge fills from the resume, with what it reads as text; "" when there's nothing to say. */
  fields: [label: string, text: (entry: E) => string][];
  /** Whether a new entry and one the resume lacks are likely the same thing renamed, e.g. a new title at the same company. */
  related?: (resume: E, profile: E) => boolean;
};

type Experience = Pick<ImportedProfile["experience"][number], "role" | "company" | "location" | "descriptor" | "volunteering" | "bullets" | "startYear" | "startMonth" | "endYear" | "endMonth" | "current">;
type Project = Pick<ImportedProfile["projects"][number], "name" | "link" | "bullets" | "startYear" | "startMonth" | "endYear" | "endMonth" | "current">;
type Education = Pick<ImportedProfile["education"][number], "degree" | "school" | "notes" | "startYear" | "startMonth" | "endYear" | "endMonth" | "current">;
type Certification = Pick<
  ImportedProfile["certifications"][number],
  "name" | "issuer" | "year" | "month" | "expiryYear" | "expiryMonth" | "credentialId" | "link"
>;
type Publication = Pick<ImportedProfile["publications"][number], "citation" | "link">;
type Reference = Pick<ImportedProfile["references"][number], "name" | "relation" | "company" | "email" | "phone">;

const joined = (...parts: string[]) => parts.map((part) => part.trim()).filter(Boolean).join(" · ");
const yesNo = (flag: boolean) => (flag ? "Yes" : "No");

const SPECS = {
  experience: {
    title: (entry: Experience) => joined(entry.role, entry.company),
    same: (resume: Experience, profile: Experience) => sameName(resume.role, profile.role) && sameName(resume.company, profile.company),
    related: (resume: Experience, profile: Experience) => resume.company.trim() !== "" && sameName(resume.company, profile.company),
    fields: [
      ["Location", (entry: Experience) => entry.location],
      ["Description", (entry: Experience) => entry.descriptor],
      ["Dates", (entry: Experience) => formatDateRange(entry)],
      ["Volunteering", (entry: Experience) => yesNo(entry.volunteering)],
      ["Bullets", (entry: Experience) => entry.bullets],
    ],
  } satisfies Spec<Experience>,
  projects: {
    title: (entry: Project) => entry.name,
    same: (resume: Project, profile: Project) => sameName(resume.name, profile.name),
    fields: [
      ["Link", (entry: Project) => entry.link],
      ["Dates", (entry: Project) => formatDateRange(entry)],
      ["Bullets", (entry: Project) => entry.bullets],
    ],
  } satisfies Spec<Project>,
  education: {
    title: (entry: Education) => joined(entry.degree, entry.school),
    same: (resume: Education, profile: Education) => sameName(resume.degree, profile.degree) && sameName(resume.school, profile.school),
    related: (resume: Education, profile: Education) => resume.school.trim() !== "" && sameName(resume.school, profile.school),
    fields: [
      ["Dates", (entry: Education) => formatDateRange(entry)],
      ["Notes", (entry: Education) => entry.notes],
    ],
  } satisfies Spec<Education>,
  certifications: {
    title: (entry: Certification) => joined(entry.name, entry.issuer),
    same: (resume: Certification, profile: Certification) => sameName(resume.name, profile.name),
    fields: [
      ["Issuer", (entry: Certification) => entry.issuer],
      ["Credential ID", (entry: Certification) => entry.credentialId],
      ["Link", (entry: Certification) => entry.link],
      ["Obtained", (entry: Certification) => formatMonthYear(entry.year, entry.month)],
      ["Expires", (entry: Certification) => formatMonthYear(entry.expiryYear, entry.expiryMonth)],
    ],
  } satisfies Spec<Certification>,
  publications: {
    title: (entry: Publication) => citationText(entry.citation),
    same: (resume: Publication, profile: Publication) => sameName(citationText(resume.citation), citationText(profile.citation)),
    fields: [["Link", (entry: Publication) => entry.link]],
  } satisfies Spec<Publication>,
  references: {
    title: (entry: Reference) => entry.name,
    same: (resume: Reference, profile: Reference) => sameName(resume.name, profile.name),
    fields: [
      ["Relation", (entry: Reference) => entry.relation],
      ["Company", (entry: Reference) => entry.company],
      ["Email", (entry: Reference) => entry.email],
      ["Phone", (entry: Reference) => entry.phone],
    ],
  } satisfies Spec<Reference>,
};

/**
 * Compares a reading with one profile's entries (D2). Answers null for a
 * profile with no entries yet: there's nothing to compare, so the preview
 * stays plain.
 */
export async function importChanges(db: PrismaClient, profileId: string, profile: ImportedProfile): Promise<ImportChanges | null> {
  const own = { where: { profileId }, orderBy: { sort: "asc" } } as const;
  const [row, skills, experience, projects, education, certifications, publications, references] = await Promise.all([
    db.profile.findUniqueOrThrow({ where: { id: profileId }, select: { headline: true, summary: true, settings: true } }),
    db.skill.findMany({ ...own, select: { name: true } }),
    db.experience.findMany(own),
    db.project.findMany(own),
    db.education.findMany(own),
    db.certification.findMany(own),
    db.publication.findMany(own),
    db.reference.findMany(own),
  ]);
  if ([experience, projects, education, certifications, publications, references].every((rows) => rows.length === 0)) return null;

  return {
    experience: compareEntries(SPECS.experience, profile.experience, experience),
    projects: compareEntries(SPECS.projects, profile.projects, projects),
    education: compareEntries(SPECS.education, profile.education, education),
    certifications: compareEntries(SPECS.certifications, profile.certifications, certifications),
    publications: compareEntries(SPECS.publications, profile.publications, publications),
    references: compareEntries(SPECS.references, profile.references, references),
    replaceAlso: replaceAlso(row, skills, profile),
  };
}

/** What a replace clears besides the entries: the headline and summary the resume doesn't replace, skills it doesn't list, hand-set orders. */
function replaceAlso(
  own: { headline: string; summary: string; settings: unknown },
  skills: { name: string }[],
  profile: ImportedProfile,
): ImportChanges["replaceAlso"] {
  const given = (key: "headline" | "summary") => (profile.basics[key] ?? "").trim() !== "";
  const listed = new Set(profile.skills.map((skill) => skill.name.trim().toLowerCase()));
  const settings = profileSettingsFrom(own.settings);
  const order = (
    [
      ["Experience", settings.experienceOrder],
      ["Projects", settings.projectOrder],
      ["Education", settings.educationOrder],
    ] as const
  ).flatMap(([label, value]) => (value === "date" ? [] : [label]));
  return {
    headline: given("headline") ? "" : own.headline.trim(),
    summary: given("summary") ? "" : own.summary.trim(),
    skills: skills.map((skill) => skill.name).filter((name) => !listed.has(name.trim().toLowerCase())),
    order,
  };
}

function compareEntries<E>(spec: Spec<E>, resume: E[], profile: E[]): SectionChanges {
  const matched = new Set<E>();
  const added: E[] = [];
  const changes: SectionChanges = { added: [], changed: [], missing: [], cleared: [], related: [] };

  for (const entry of resume) {
    const existing = profile.find((candidate) => spec.same(entry, candidate));
    if (!existing) {
      added.push(entry);
      changes.added.push(spec.title(entry));
      continue;
    }
    matched.add(existing);
    const texts = spec.fields.map(([label, text]) => ({ label, before: text(existing).trim(), after: text(entry).trim() }));
    const fields = texts.filter(({ before, after }) => after !== "" && after !== before);
    const cleared = texts.filter(({ before, after }) => after === "" && before !== "");
    if (fields.length > 0) changes.changed.push({ title: spec.title(existing), fields });
    if (cleared.length > 0) changes.cleared.push({ title: spec.title(existing), fields: cleared });
  }

  const missing = profile.filter((entry) => !matched.has(entry));
  for (const entry of missing) changes.missing.push(spec.title(entry));
  const related = spec.related;
  if (related) {
    for (const entry of added) {
      const other = missing.find((candidate) => related(entry, candidate));
      if (other) changes.related.push({ added: spec.title(entry), missing: spec.title(other) });
    }
  }
  return changes;
}
