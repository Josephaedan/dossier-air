import { z } from "zod";

import { citationText, publicationHref } from "@/lib/citation";
import { countryCodeFor } from "@/lib/job-search/countries";
import {
  languageLevelLabel,
  linkLabel,
  resumeCertifications,
  resumeCustomSections,
  resumePublications,
  type DateSpan,
  type ProfileData,
  type SkillItem,
} from "@/lib/profile";
import { webHref } from "@/lib/web-link";

import { applyPublicFields, type PublicFields } from "./fields";

// Maps the Public profile to JSON Resume v1.0.0 (#27, ADR-0002), applying
// Public fields first so hidden contact details never leave the server.
// Fields JSON Resume lacks go in the documented `x-dossier-air` root extension
// (see docs/content-api.md), keeping every standard section strictly compliant.

export const JSON_RESUME_SCHEMA_URL = "https://raw.githubusercontent.com/jsonresume/resume-schema/v1.0.0/schema.json";

const emailCheck = z.email();
const PRIMARY_SITE_LABEL = /^(?:website|portfolio)$/i;

type DossierAirWorkExtension = { index: number; skills: string[] };
type DossierAirVolunteerExtension = { index: number; location?: string; skills?: string[] };
type DossierAirEducationExtension = { index: number; notes: string };
type DossierAirCertificateExtension = { index: number; expiryDate?: string; credentialId?: string };
type DossierAirCustomItem = {
  title?: string;
  subtitle?: string;
  startDate?: string;
  endDate?: string;
  details?: string;
  url?: string;
};
type DossierAirCustomSection = {
  title: string;
  format: "ENTRIES" | "LINES" | "INLINE";
  items: DossierAirCustomItem[];
};

type DossierAirExtension = {
  version: 1;
  country?: string;
  work?: DossierAirWorkExtension[];
  volunteer?: DossierAirVolunteerExtension[];
  education?: DossierAirEducationExtension[];
  certificates?: DossierAirCertificateExtension[];
  customSections?: DossierAirCustomSection[];
};

type JsonResume = {
  $schema: string;
  basics?: {
    name?: string;
    label?: string;
    email?: string;
    phone?: string;
    url?: string;
    summary?: string;
    location?: {
      address?: string;
      city?: string;
      countryCode?: string;
    };
    profiles?: Array<{ network: string; url: string }>;
  };
  work?: Array<{
    name?: string;
    location?: string;
    position?: string;
    startDate?: string;
    endDate?: string;
    summary?: string;
    highlights?: string[];
  }>;
  volunteer?: Array<{
    organization?: string;
    position?: string;
    startDate?: string;
    endDate?: string;
    summary?: string;
    highlights?: string[];
  }>;
  education?: Array<{
    institution?: string;
    studyType?: string;
    startDate?: string;
    endDate?: string;
  }>;
  certificates?: Array<{
    name: string;
    date?: string;
    issuer?: string;
    url?: string;
  }>;
  publications?: Array<{
    name: string;
    url?: string;
  }>;
  skills?: Array<{
    name: string;
    keywords: string[];
  }>;
  languages?: Array<{
    language: string;
    fluency: string;
  }>;
  projects?: Array<{
    name?: string;
    highlights?: string[];
    keywords?: string[];
    startDate?: string;
    endDate?: string;
    url?: string;
  }>;
  meta: {
    version: "v1.0.0";
  };
  "x-dossier-air"?: DossierAirExtension;
};

/** Trimmed text, or undefined when empty. */
const text = (value: string): string | undefined => {
  const trimmed = value.trim();
  return trimmed || undefined;
};

/** Formats a Gregorian year/month pair as JSON Resume ISO 8601 (`YYYY` or `YYYY-MM`). */
function isoDate(year: number | null, month: number | null): string | undefined {
  if (year === null || !Number.isInteger(year) || year < 1000 || year > 2999) return undefined;
  if (month !== null && Number.isInteger(month) && month >= 1 && month <= 12) {
    return `${year}-${String(month).padStart(2, "0")}`;
  }
  return String(year);
}

/** Start and end dates for a span; ongoing entries omit `endDate`. */
function spanDates(span: DateSpan): { startDate?: string; endDate?: string } {
  const startDate = isoDate(span.startYear, span.startMonth);
  const endDate = span.current ? undefined : isoDate(span.endYear, span.endMonth);
  return {
    ...(startDate ? { startDate } : {}),
    ...(endDate ? { endDate } : {}),
  };
}

/** Splits a bullets text field into plain-text highlights without empty lines. */
function highlightsOf(bullets: string): string[] {
  return bullets
    .split(/\r?\n/)
    .map((line) => citationText(line))
    .filter(Boolean);
}

/** Resolves linked skill IDs to their names, skipping unknown or blank skills. */
function skillNames(skillIds: readonly string[], byId: ReadonlyMap<string, SkillItem>): string[] {
  return skillIds.flatMap((id) => {
    const name = byId.get(id)?.name.trim();
    return name ? [name] : [];
  });
}

/** Groups skills by their display group, preserving first-seen order. */
function groupSkills(skills: readonly SkillItem[]): NonNullable<JsonResume["skills"]> {
  const groups = new Map<string, string[]>();
  for (const skill of skills) {
    const name = text(skill.name);
    if (!name) continue;
    const group = text(skill.group) ?? "Skills";
    const list = groups.get(group);
    if (list) list.push(name);
    else groups.set(group, [name]);
  }
  return [...groups.entries()].map(([name, keywords]) => ({ name, keywords }));
}

/**
 * Converts a ProfileData value into valid JSON Resume v1.0.0 after applying
 * Public fields. Never includes `dob`, `showAge`, `photo`, `references`,
 * `facts`, or entries marked `onResumes: false`.
 */
export function profileToJsonResume(rawProfile: ProfileData, fields: PublicFields): JsonResume {
  const profile = applyPublicFields(rawProfile, fields);
  const skillById = new Map(profile.skills.map((skill) => [skill.id, skill]));
  const extension: Omit<DossierAirExtension, "version"> = {};

  // Basics
  const rawEmail = text(profile.basics.email);
  const email = rawEmail && emailCheck.safeParse(rawEmail).success ? rawEmail : undefined;
  const address = text(profile.basics.address);
  const city = text(profile.basics.city);
  const rawCountry = text(profile.basics.country);
  const countryCode = rawCountry ? countryCodeFor(rawCountry).toUpperCase() || undefined : undefined;
  if (rawCountry && !countryCode) extension.country = rawCountry;

  const location: NonNullable<JsonResume["basics"]>["location"] = {
    ...(address ? { address } : {}),
    ...(city ? { city } : {}),
    ...(countryCode ? { countryCode } : {}),
  };

  let primaryUrl: string | undefined;
  const profiles: Array<{ network: string; url: string }> = [];
  for (const link of profile.basics.links) {
    const url = webHref(link.url);
    if (!url) continue;
    const label = text(link.label);
    if (!primaryUrl && label && PRIMARY_SITE_LABEL.test(label)) {
      primaryUrl = url;
    } else {
      profiles.push({ network: label ?? linkLabel(url), url });
    }
  }

  const name = text(profile.basics.name);
  const label = text(profile.basics.headline);
  const phone = text(profile.basics.phone);
  const summary = text(profile.basics.summary);
  const basics: NonNullable<JsonResume["basics"]> = {
    ...(name ? { name } : {}),
    ...(label ? { label } : {}),
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {}),
    ...(primaryUrl ? { url: primaryUrl } : {}),
    ...(summary ? { summary } : {}),
    ...(Object.keys(location).length > 0 ? { location } : {}),
    ...(profiles.length > 0 ? { profiles } : {}),
  };

  // Experience → work (paid) and volunteer
  const work: NonNullable<JsonResume["work"]> = [];
  const workExt: DossierAirWorkExtension[] = [];
  const volunteer: NonNullable<JsonResume["volunteer"]> = [];
  const volunteerExt: DossierAirVolunteerExtension[] = [];

  for (const entry of profile.experience) {
    const company = text(entry.company);
    const position = text(entry.role);
    const entryLocation = text(entry.location);
    const descriptor = text(entry.descriptor);
    const highlights = highlightsOf(entry.bullets);
    const linked = skillNames(entry.skillIds, skillById);
    const dates = spanDates(entry);

    if (entry.volunteering) {
      const index = volunteer.length;
      volunteer.push({
        ...(company ? { organization: company } : {}),
        ...(position ? { position } : {}),
        ...dates,
        ...(descriptor ? { summary: descriptor } : {}),
        ...(highlights.length > 0 ? { highlights } : {}),
      });
      if (entryLocation || linked.length > 0) {
        volunteerExt.push({
          index,
          ...(entryLocation ? { location: entryLocation } : {}),
          ...(linked.length > 0 ? { skills: linked } : {}),
        });
      }
    } else {
      const index = work.length;
      work.push({
        ...(company ? { name: company } : {}),
        ...(entryLocation ? { location: entryLocation } : {}),
        ...(position ? { position } : {}),
        ...dates,
        ...(descriptor ? { summary: descriptor } : {}),
        ...(highlights.length > 0 ? { highlights } : {}),
      });
      if (linked.length > 0) workExt.push({ index, skills: linked });
    }
  }
  if (workExt.length > 0) extension.work = workExt;
  if (volunteerExt.length > 0) extension.volunteer = volunteerExt;

  // Projects
  const projects: NonNullable<JsonResume["projects"]> = profile.projects.map((entry) => {
    const projectName = text(entry.name);
    const url = webHref(entry.link) ?? undefined;
    const highlights = highlightsOf(entry.bullets);
    const keywords = skillNames(entry.skillIds, skillById);
    return {
      ...(projectName ? { name: projectName } : {}),
      ...spanDates(entry),
      ...(url ? { url } : {}),
      ...(highlights.length > 0 ? { highlights } : {}),
      ...(keywords.length > 0 ? { keywords } : {}),
    };
  });

  // Education
  const education: NonNullable<JsonResume["education"]> = [];
  const educationExt: DossierAirEducationExtension[] = [];
  for (const entry of profile.education) {
    const index = education.length;
    const institution = text(entry.school);
    const studyType = text(entry.degree);
    const notes = text(entry.notes);
    education.push({
      ...(institution ? { institution } : {}),
      ...(studyType ? { studyType } : {}),
      ...spanDates(entry),
    });
    if (notes) educationExt.push({ index, notes });
  }
  if (educationExt.length > 0) extension.education = educationExt;

  // Certifications (public only: onResumes)
  const certificates: NonNullable<JsonResume["certificates"]> = [];
  const certExt: DossierAirCertificateExtension[] = [];
  for (const entry of resumeCertifications(profile.certifications)) {
    const index = certificates.length;
    const certName = entry.name.trim();
    const issuer = text(entry.issuer);
    const date = isoDate(entry.year, entry.month);
    const url = webHref(entry.link) ?? undefined;
    const expiryDate = isoDate(entry.expiryYear, entry.expiryMonth);
    const credentialId = text(entry.credentialId);
    certificates.push({
      name: certName,
      ...(date ? { date } : {}),
      ...(issuer ? { issuer } : {}),
      ...(url ? { url } : {}),
    });
    if (expiryDate || credentialId) {
      certExt.push({
        index,
        ...(expiryDate ? { expiryDate } : {}),
        ...(credentialId ? { credentialId } : {}),
      });
    }
  }
  if (certExt.length > 0) extension.certificates = certExt;

  // Publications (public only: onResumes)
  const publications: NonNullable<JsonResume["publications"]> = resumePublications(profile.publications).map((entry) => {
    const url = publicationHref(entry.link) ?? undefined;
    return {
      name: citationText(entry.citation),
      ...(url ? { url } : {}),
    };
  });

  // Skills & languages
  const skills = groupSkills(profile.skills);
  const languages: NonNullable<JsonResume["languages"]> = profile.languages.flatMap((entry) => {
    const language = text(entry.name);
    return language ? [{ language, fluency: languageLevelLabel(entry.level) }] : [];
  });

  // Custom sections (public only: onResumes)
  const customSections: DossierAirCustomSection[] = resumeCustomSections(profile.customSections).map((section) => ({
    title: section.title,
    format: section.format,
    items: section.items.map((item) => {
      const title = text(item.title);
      const subtitle = text(item.subtitle);
      const details = text(item.details);
      const url = webHref(item.link) ?? undefined;
      return {
        ...(title ? { title } : {}),
        ...(subtitle ? { subtitle } : {}),
        ...spanDates(item),
        ...(details ? { details } : {}),
        ...(url ? { url } : {}),
      };
    }),
  }));
  if (customSections.length > 0) extension.customSections = customSections;

  return {
    $schema: JSON_RESUME_SCHEMA_URL,
    ...(Object.keys(basics).length > 0 ? { basics } : {}),
    ...(work.length > 0 ? { work } : {}),
    ...(volunteer.length > 0 ? { volunteer } : {}),
    ...(education.length > 0 ? { education } : {}),
    ...(certificates.length > 0 ? { certificates } : {}),
    ...(publications.length > 0 ? { publications } : {}),
    ...(skills.length > 0 ? { skills } : {}),
    ...(languages.length > 0 ? { languages } : {}),
    ...(projects.length > 0 ? { projects } : {}),
    meta: { version: "v1.0.0" },
    ...(Object.keys(extension).length > 0 ? { "x-dossier-air": { version: 1, ...extension } } : {}),
  };
}
