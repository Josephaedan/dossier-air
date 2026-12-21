import { z } from "zod";

import type { ProfileData } from "@/lib/profile";

// The Public fields (ADR-0009): which contact details of the Public profile go
// on resumes given to Visitors. A stranger shouldn't get the phone number or
// the street address unless the Owner says so.

export const PUBLIC_FIELDS = [
  { key: "email", label: "Email address" },
  { key: "phone", label: "Phone number" },
  { key: "address", label: "Street address" },
  { key: "location", label: "City and country" },
  { key: "links", label: "Links" },
] as const;

type PublicFieldKey = (typeof PUBLIC_FIELDS)[number]["key"];
export type PublicFields = Record<PublicFieldKey, boolean>;

/** Phone and street address are hidden until the Owner allows them. */
export const DEFAULT_PUBLIC_FIELDS: PublicFields = { email: true, phone: false, address: false, location: true, links: true };

/** As stored; a field it doesn't mention reads as its default. */
export const publicFieldsSchema = z.object({
  email: z.boolean().catch(DEFAULT_PUBLIC_FIELDS.email),
  phone: z.boolean().catch(DEFAULT_PUBLIC_FIELDS.phone),
  address: z.boolean().catch(DEFAULT_PUBLIC_FIELDS.address),
  location: z.boolean().catch(DEFAULT_PUBLIC_FIELDS.location),
  links: z.boolean().catch(DEFAULT_PUBLIC_FIELDS.links),
});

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
