import { z } from "zod";

import type { ProfileData } from "@/lib/profile";

// The Public fields (ADR-0009): which contact details of the Public profile go
// on resumes given to Visitors. A stranger shouldn't get the phone number or
// the street address unless the Owner says so.

export const PUBLIC_FIELDS = [
  { key: "email", label: "Email address", shown: true },
  { key: "phone", label: "Phone number", shown: false },
  { key: "address", label: "Street address", shown: false },
  { key: "location", label: "City and country", shown: true },
  { key: "links", label: "Links", shown: true },
] as const;

type PublicFieldKey = (typeof PUBLIC_FIELDS)[number]["key"];
export type PublicFields = Record<PublicFieldKey, boolean>;

/** Phone and street address are hidden until the Owner allows them. */
export const DEFAULT_PUBLIC_FIELDS = Object.fromEntries(PUBLIC_FIELDS.map(({ key, shown }) => [key, shown])) as PublicFields;

/** As stored; a field it doesn't mention reads as its default. */
export const publicFieldsSchema = z.object(Object.fromEntries(PUBLIC_FIELDS.map(({ key, shown }) => [key, z.boolean().catch(shown)])) as Record<PublicFieldKey, z.ZodCatch<z.ZodBoolean>>);

/**
 * The profile as a Visitor may see it: contact details the Owner hasn't made
 * public are left empty. The date of birth and age are never public.
 */
export function applyPublicFields(profile: ProfileData, fields: PublicFields): ProfileData {
  const { basics } = profile;
  return {
    ...profile,
    basics: {
      ...basics,
      email: fields.email ? basics.email : "",
      phone: fields.phone ? basics.phone : "",
      address: fields.address ? basics.address : "",
      city: fields.location ? basics.city : "",
      country: fields.location ? basics.country : "",
      links: fields.links ? basics.links : [],
      dob: "",
      showAge: false,
    },
  };
}
