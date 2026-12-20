import "server-only";

import type { PrismaClient } from "@/generated/prisma/client";
import { citationText } from "@/lib/citation";
import { formatDateRange, formatMonthYear, sameName } from "@/lib/profile";
import type { ImportedProfile } from "@/lib/profile-import";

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
};
export type ImportChanges = {
  experience: SectionChanges;
  projects: SectionChanges;
  education: SectionChanges;
  certifications: SectionChanges;
  publications: SectionChanges;
  references: SectionChanges;
};

type Spec<E> = {
  /** The entry's name in the preview, as the profile or the resume has it. */
  title: (entry: E) => string;
  /** Whether a resume entry and a profile entry are the same one (as the merge decides). */
  same: (resume: E, profile: E) => boolean;
  /** Each field the merge fills from the resume, with what it reads as text; "" when there's nothing to say. */
  fields: [label: string, text: (entry: E) => string][];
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
  const [experience, projects, education, certifications, publications, references] = await Promise.all([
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
  };
}

function compareEntries<E>(spec: Spec<E>, resume: E[], profile: E[]): SectionChanges {
  const matched = new Set<E>();
  const changes: SectionChanges = { added: [], changed: [], missing: [] };

  for (const entry of resume) {
    const existing = profile.find((candidate) => spec.same(entry, candidate));
    if (!existing) {
      changes.added.push(spec.title(entry));
      continue;
    }
    matched.add(existing);
    const fields = spec.fields.flatMap(([label, text]): FieldChange[] => {
      const after = text(entry).trim();
      const before = text(existing).trim();
      return after !== "" && after !== before ? [{ label, before, after }] : [];
    });
    if (fields.length > 0) changes.changed.push({ title: spec.title(existing), fields });
  }

  for (const entry of profile) if (!matched.has(entry)) changes.missing.push(spec.title(entry));
  return changes;
}
