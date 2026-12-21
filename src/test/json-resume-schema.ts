import { z } from "zod";

// Strict Zod mirror of the official JSON Resume v1.0.0 schema:
// https://raw.githubusercontent.com/jsonresume/resume-schema/v1.0.0/schema.json
// Used by tests to verify /api/public/profile output without adding a runtime
// JSON Schema validator dependency.

/** JSON Resume's `iso8601` pattern: YYYY, YYYY-MM, or YYYY-MM-DD (years 1000–2999). */
const ISO8601_DATE = /^([1-2]\d{3}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])|[1-2]\d{3}-(0[1-9]|1[0-2])|[1-2]\d{3})$/;
const isoDate = z.string().regex(ISO8601_DATE, "Expected ISO 8601 date (YYYY, YYYY-MM, or YYYY-MM-DD)");
const uri = z.url();
const email = z.email();

const locationSchema = z
  .object({
    address: z.string().optional(),
    postalCode: z.string().optional(),
    city: z.string().optional(),
    countryCode: z.string().regex(/^[A-Z]{2}$/, "Expected ISO 3166-1 alpha-2 country code").optional(),
    region: z.string().optional(),
  })
  .strict();

const socialProfileSchema = z
  .object({
    network: z.string().optional(),
    username: z.string().optional(),
    url: uri.optional(),
  })
  .strict();

const basicsSchema = z
  .object({
    name: z.string().optional(),
    label: z.string().optional(),
    image: uri.optional(),
    email: email.optional(),
    phone: z.string().optional(),
    url: uri.optional(),
    summary: z.string().optional(),
    location: locationSchema.optional(),
    profiles: z.array(socialProfileSchema).optional(),
  })
  .strict();

const workSchema = z
  .object({
    name: z.string().optional(),
    location: z.string().optional(),
    description: z.string().optional(),
    position: z.string().optional(),
    url: uri.optional(),
    startDate: isoDate.optional(),
    endDate: isoDate.optional(),
    summary: z.string().optional(),
    highlights: z.array(z.string()).optional(),
  })
  .strict();

const volunteerSchema = z
  .object({
    organization: z.string().optional(),
    position: z.string().optional(),
    url: uri.optional(),
    startDate: isoDate.optional(),
    endDate: isoDate.optional(),
    summary: z.string().optional(),
    highlights: z.array(z.string()).optional(),
  })
  .strict();

const educationSchema = z
  .object({
    institution: z.string().optional(),
    url: uri.optional(),
    area: z.string().optional(),
    studyType: z.string().optional(),
    startDate: isoDate.optional(),
    endDate: isoDate.optional(),
    score: z.string().optional(),
    courses: z.array(z.string()).optional(),
  })
  .strict();

const awardSchema = z
  .object({
    title: z.string().optional(),
    date: isoDate.optional(),
    awarder: z.string().optional(),
    summary: z.string().optional(),
  })
  .strict();

const certificateSchema = z
  .object({
    name: z.string().optional(),
    date: isoDate.optional(),
    issuer: z.string().optional(),
    url: uri.optional(),
  })
  .strict();

const publicationSchema = z
  .object({
    name: z.string().optional(),
    publisher: z.string().optional(),
    releaseDate: isoDate.optional(),
    url: uri.optional(),
    summary: z.string().optional(),
  })
  .strict();

const skillSchema = z
  .object({
    name: z.string().optional(),
    level: z.string().optional(),
    keywords: z.array(z.string()).optional(),
  })
  .strict();

const languageSchema = z
  .object({
    language: z.string().optional(),
    fluency: z.string().optional(),
  })
  .strict();

const interestSchema = z
  .object({
    name: z.string().optional(),
    keywords: z.array(z.string()).optional(),
  })
  .strict();

const referenceSchema = z
  .object({
    name: z.string().optional(),
    reference: z.string().optional(),
  })
  .strict();

const projectSchema = z
  .object({
    name: z.string().optional(),
    description: z.string().optional(),
    highlights: z.array(z.string()).optional(),
    keywords: z.array(z.string()).optional(),
    startDate: isoDate.optional(),
    endDate: isoDate.optional(),
    url: uri.optional(),
    roles: z.array(z.string()).optional(),
    entity: z.string().optional(),
    type: z.string().optional(),
  })
  .strict();

const metaSchema = z
  .object({
    canonical: uri.optional(),
    version: z.string().optional(),
    lastModified: z.string().optional(),
  })
  .strict();

const dossierAirExtensionSchema = z
  .object({
    version: z.literal(1),
    country: z.string().min(1).optional(),
    work: z.array(z.object({ index: z.number().int().min(0), skills: z.array(z.string().min(1)).min(1) }).strict()).min(1).optional(),
    volunteer: z
      .array(
        z
          .object({
            index: z.number().int().min(0),
            location: z.string().min(1).optional(),
            skills: z.array(z.string().min(1)).min(1).optional(),
          })
          .strict(),
      )
      .min(1)
      .optional(),
    education: z.array(z.object({ index: z.number().int().min(0), notes: z.string().min(1) }).strict()).min(1).optional(),
    certificates: z
      .array(
        z
          .object({
            index: z.number().int().min(0),
            expiryDate: isoDate.optional(),
            credentialId: z.string().min(1).optional(),
          })
          .strict(),
      )
      .min(1)
      .optional(),
    customSections: z
      .array(
        z
          .object({
            title: z.string(),
            format: z.enum(["ENTRIES", "LINES", "INLINE"]),
            items: z
              .array(
                z
                  .object({
                    title: z.string().min(1).optional(),
                    subtitle: z.string().min(1).optional(),
                    startDate: isoDate.optional(),
                    endDate: isoDate.optional(),
                    details: z.string().min(1).optional(),
                    url: uri.optional(),
                  })
                  .strict(),
              )
              .min(1),
          })
          .strict(),
      )
      .min(1)
      .optional(),
  })
  .strict();

export const jsonResumeSchema = z
  .object({
    $schema: uri.optional(),
    basics: basicsSchema.optional(),
    work: z.array(workSchema).optional(),
    volunteer: z.array(volunteerSchema).optional(),
    education: z.array(educationSchema).optional(),
    awards: z.array(awardSchema).optional(),
    certificates: z.array(certificateSchema).optional(),
    publications: z.array(publicationSchema).optional(),
    skills: z.array(skillSchema).optional(),
    languages: z.array(languageSchema).optional(),
    interests: z.array(interestSchema).optional(),
    references: z.array(referenceSchema).optional(),
    projects: z.array(projectSchema).optional(),
    meta: metaSchema.optional(),
    "x-dossier-air": dossierAirExtensionSchema.optional(),
  })
  .strict();
