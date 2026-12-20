import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { LanguageLevel } from "@/generated/prisma/enums";
import type { ImportedProfile } from "@/lib/profile-import";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

import { importChanges } from "./profile-import-changes";

const client = createTestClient();
const prisma = () => client;

beforeEach(() => resetDatabase(prisma()));
afterAll(() => prisma().$disconnect());

const noDates = { startYear: null, startMonth: null, endYear: null, endMonth: null, current: false };

/** What the resume says: one role the profile lacks, one it has with a new bullet, and more. */
const resume: ImportedProfile = {
  leftOut: [],
  levels: null,
  basics: {},
  links: [],
  skills: [],
  languages: [{ name: "Dutch", level: LanguageLevel.NATIVE, levelGiven: true }],
  experience: [
    { role: "Design Lead", company: "Acme Payments", location: "", descriptor: "", volunteering: false, bullets: "Led the payout redesign", skills: [], startYear: 2021, startMonth: 3, endYear: null, endMonth: null, current: true, unverified: [] },
    { role: "product designer", company: "Fieldnote", location: "", descriptor: "", volunteering: false, bullets: "Led the redesign", skills: [], ...noDates, unverified: [] },
  ],
  projects: [
    { name: "Payout simulator", link: "github.com/john/payout-sim", bullets: "", skills: [], ...noDates, unverified: [] },
    { name: "Design tokens CLI", link: "", bullets: "Built a CLI", skills: [], startYear: 2024, startMonth: null, endYear: null, endMonth: null, current: true, unverified: [] },
  ],
  education: [{ degree: "MSc Interaction Design", school: "TU Delft", notes: "", startYear: 2015, startMonth: null, endYear: 2017, endMonth: null, current: false, unverified: [] }],
  certifications: [
    { name: "certified accessibility specialist", issuer: "", year: null, month: null, expiryYear: null, expiryMonth: null, credentialId: "IDI-99", link: "", unverified: [] },
    { name: "First aid", issuer: "Red Cross", year: 2019, month: null, expiryYear: null, expiryMonth: null, credentialId: "", link: "", unverified: [] },
  ],
  publications: [
    { citation: "Doe, J. (2024). Calm payouts.", link: "https://doi.org/10.5555/1", unverified: [] },
    { citation: "Doe, J. (2025). A new one.", link: "", unverified: [] },
  ],
  references: [{ name: "Jane Doe", relation: "Manager", company: "", email: "", phone: "", unverified: [] }],
};

/** The profile as it is now: a role, project, degree, certification, publication and reference, some the resume shares. */
async function profileWithEntries() {
  await prisma().experience.create({
    data: { profileId: TEST_PROFILE_ID, role: "Product Designer", company: "Fieldnote", location: "Amsterdam", bullets: "My own bullets", startYear: 2018, sort: 0 },
  });
  await prisma().project.create({ data: { profileId: TEST_PROFILE_ID, name: "Payout simulator", bullets: "My own project bullets", startYear: 2023, sort: 0 } });
  await prisma().project.create({ data: { profileId: TEST_PROFILE_ID, name: "Old side project", bullets: "", sort: 1 } });
  await prisma().education.create({
    data: { profileId: TEST_PROFILE_ID, degree: "MSc Interaction Design", school: "TU Delft", startYear: 2015, endYear: 2017, notes: "", sort: 0 },
  });
  await prisma().certification.create({
    data: { profileId: TEST_PROFILE_ID, name: "Certified Accessibility Specialist", issuer: "Inclusive Design Institute", year: 2022, month: 6, expiryYear: 2028, expiryMonth: 6, sort: 0 },
  });
  await prisma().publication.create({ data: { profileId: TEST_PROFILE_ID, citation: "**Doe, J.** (2024). *Calm payouts.*", sort: 0 } });
  await prisma().reference.create({ data: { profileId: TEST_PROFILE_ID, name: "jane doe", relation: "", company: "Fieldnote", sort: 0 } });
}

describe("importChanges (D2: what a resume import would change)", () => {
  it("is nothing for an empty profile, so the preview stays plain", async () => {
    expect(await importChanges(prisma(), TEST_PROFILE_ID, resume)).toBeNull();
  });

  it("lists new entries, changed entries with before and after, and entries the resume lacks, per section", async () => {
    await profileWithEntries();
    const changes = await importChanges(prisma(), TEST_PROFILE_ID, resume);

    // Matched by role and company, whatever the case: not new.
    expect(changes?.experience.added).toEqual(["Design Lead · Acme Payments"]);
    expect(changes?.experience.changed).toEqual([
      { title: "Product Designer · Fieldnote", fields: [{ label: "Bullets", before: "My own bullets", after: "Led the redesign" }] },
    ]);
    expect(changes?.experience.missing).toEqual([]);

    expect(changes?.projects.added).toEqual(["Design tokens CLI"]);
    // A blank in the resume keeps what's there, so the bullets aren't a change; the link is.
    expect(changes?.projects.changed).toEqual([{ title: "Payout simulator", fields: [{ label: "Link", before: "", after: "github.com/john/payout-sim" }] }]);
    expect(changes?.projects.missing).toEqual(["Old side project"]);

    // The same on every field: nothing to show.
    expect(changes?.education).toEqual({ added: [], changed: [], missing: [] });

    expect(changes?.certifications.added).toEqual(["First aid · Red Cross"]);
    expect(changes?.certifications.changed).toEqual([
      {
        title: "Certified Accessibility Specialist · Inclusive Design Institute",
        fields: [{ label: "Credential ID", before: "", after: "IDI-99" }],
      },
    ]);

    expect(changes?.publications.added).toEqual(["Doe, J. (2025). A new one."]);
    expect(changes?.publications.changed).toEqual([{ title: "Doe, J. (2024). Calm payouts.", fields: [{ label: "Link", before: "", after: "https://doi.org/10.5555/1" }] }]);

    expect(changes?.references.added).toEqual([]);
    expect(changes?.references.changed).toEqual([{ title: "jane doe", fields: [{ label: "Relation", before: "", after: "Manager" }] }]);
  });

  it("shows a date the resume gives as a change, and leaves dates it doesn't give alone", async () => {
    await profileWithEntries();
    const dated = { ...resume, experience: [{ ...resume.experience[1], startYear: 2019, startMonth: 1, current: true }] };
    const changes = await importChanges(prisma(), TEST_PROFILE_ID, dated);
    expect(changes?.experience.changed).toEqual([
      {
        title: "Product Designer · Fieldnote",
        fields: [
          { label: "Dates", before: "2018", after: "Jan 2019 – Present" },
          { label: "Bullets", before: "My own bullets", after: "Led the redesign" },
        ],
      },
    ]);
  });

  it("counts a role the resume marks as volunteering as a change, since the merge takes it", async () => {
    await profileWithEntries();
    // Same dates, bullets and place as the profile's role; only its volunteering flag differs.
    const volunteer = { ...resume, experience: [{ ...resume.experience[1], volunteering: true, bullets: "My own bullets", startYear: 2018, endYear: null }] };
    const changes = await importChanges(prisma(), TEST_PROFILE_ID, volunteer);
    expect(changes?.experience.changed).toEqual([{ title: "Product Designer · Fieldnote", fields: [{ label: "Volunteering", before: "No", after: "Yes" }] }]);
    expect(changes?.experience.missing).toEqual([]);
  });
});
