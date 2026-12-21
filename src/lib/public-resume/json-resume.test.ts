import { describe, expect, it } from "vitest";

import { demoProfile } from "@/lib/demo-profile";
import type { ProfileData } from "@/lib/profile";
import { customKey, DEFAULT_SECTION_LAYOUT } from "@/lib/resume-sections";
import { jsonResumeSchema } from "@/test/json-resume-schema";

import { DEFAULT_PUBLIC_FIELDS } from "./fields";
import { JSON_RESUME_SCHEMA_URL, profileToJsonResume } from "./json-resume";

const emptyProfile = (): ProfileData => ({
  basics: {
    name: "",
    headline: "",
    email: "",
    phone: "",
    dob: "",
    address: "",
    city: "",
    country: "",
    summary: "",
    showAge: false,
    links: [],
  },
  photo: null,
  skills: [],
  languages: [],
  experience: [],
  projects: [],
  education: [],
  certifications: [],
  publications: [],
  references: [],
  customSections: [],
  facts: [],
});

describe("profileToJsonResume", () => {
  it("converts the demo profile into valid JSON Resume v1.0.0", () => {
    const original = demoProfile();
    original.basics.phone = "+31 6 1234 5678";
    original.basics.address = "12 Canal Street";
    original.basics.dob = "1990-04-02";
    original.basics.showAge = true;
    original.photo = { src: "data:image/jpeg;base64,/9j/4AAQ", onResumes: true };

    const result = profileToJsonResume(original, DEFAULT_PUBLIC_FIELDS);
    const parsed = jsonResumeSchema.parse(result);

    expect(parsed.$schema).toBe(JSON_RESUME_SCHEMA_URL);
    expect(parsed.meta).toEqual({ version: "v1.0.0" });
    expect(parsed.basics?.name).toBe(original.basics.name);
    expect(parsed.basics?.label).toBe(original.basics.headline);
    expect(parsed.basics?.email).toBe(original.basics.email);
    expect(parsed.basics?.summary).toBe(original.basics.summary);
    expect(parsed.basics?.location?.city).toBe(original.basics.city);
    expect(parsed.basics?.location?.countryCode).toBe("NL");
    expect(parsed.basics?.url).toBe("https://example.com/");
    expect(parsed.basics?.profiles).toEqual([{ network: "LinkedIn", url: "https://linkedin.com/in/janedoe-example" }]);

    // Default Public fields hide phone & address; dob, showAge, photo, references and facts are never public.
    expect(parsed.basics?.phone).toBeUndefined();
    expect(parsed.basics?.location?.address).toBeUndefined();
    expect(parsed.basics?.image).toBeUndefined();
    expect(parsed.references).toBeUndefined();
    const serialized = JSON.stringify(parsed);
    expect(serialized).not.toContain("+31 6 1234 5678");
    expect(serialized).not.toContain("12 Canal Street");
    expect(serialized).not.toContain("1990-04-02");
    expect(serialized).not.toContain("data:image/jpeg");
    for (const ref of original.references) expect(serialized).not.toContain(ref.name);
    for (const fact of original.facts) expect(serialized).not.toContain(fact.text);

    // Paid roles map to work, with linked skills in x-dossier-air.work.
    expect(parsed.work?.length).toBe(original.experience.length);
    expect(parsed.work?.[0]?.name).toBe(original.experience[0]?.company);
    expect(parsed.work?.[0]?.position).toBe(original.experience[0]?.role);
    expect(parsed.work?.[0]?.location).toBe(original.experience[0]?.location);
    expect(parsed.work?.[0]?.summary).toBe(original.experience[0]?.descriptor);
    expect(parsed.work?.[0]?.endDate).toBeUndefined();
    expect(parsed["x-dossier-air"]?.work?.[0]?.index).toBe(0);
    expect(parsed["x-dossier-air"]?.work?.[0]?.skills.length).toBeGreaterThan(0);

    // Projects carry linked skills in standard JSON Resume `keywords`.
    expect(parsed.projects?.length).toBe(original.projects.length);
    expect(parsed.projects?.[0]?.keywords?.length).toBeGreaterThan(0);

    // Languages use readable fluency labels.
    expect(parsed.languages?.length).toBe(original.languages.length);
    expect(parsed.languages?.[0]?.fluency).toBeTruthy();

    // Does not mutate the input profile.
    expect(original.basics.phone).toBe("+31 6 1234 5678");
    expect(original.basics.dob).toBe("1990-04-02");
  });

  it("respects every Public fields toggle", () => {
    const profile = demoProfile();
    profile.basics.phone = "+31 6 1234 5678";
    profile.basics.address = "12 Canal Street";
    profile.basics.country = "Neverlandia";

    const allShown = jsonResumeSchema.parse(
      profileToJsonResume(profile, { email: true, phone: true, address: true, location: true, links: true }),
    );
    expect(allShown.basics?.phone).toBe("+31 6 1234 5678");
    expect(allShown.basics?.location?.address).toBe("12 Canal Street");
    expect(allShown.basics?.location?.city).toBe(profile.basics.city);
    expect(allShown.basics?.location?.countryCode).toBeUndefined();
    expect(allShown["x-dossier-air"]?.country).toBe("Neverlandia");

    const allHidden = jsonResumeSchema.parse(
      profileToJsonResume(profile, { email: false, phone: false, address: false, location: false, links: false }),
    );
    expect(allHidden.basics?.email).toBeUndefined();
    expect(allHidden.basics?.phone).toBeUndefined();
    expect(allHidden.basics?.location).toBeUndefined();
    expect(allHidden.basics?.url).toBeUndefined();
    expect(allHidden.basics?.profiles).toBeUndefined();
    expect(allHidden["x-dossier-air"]?.country).toBeUndefined();
  });

  it("separates volunteering into volunteer and records location and skills in x-dossier-air", () => {
    const profile = emptyProfile();
    profile.skills = [{ id: "s1", name: "TypeScript", group: "Languages" }];
    profile.experience = [
      {
        id: "e1",
        role: "Engineer",
        company: "Acme",
        location: "Berlin",
        descriptor: "B2B SaaS",
        volunteering: false,
        startYear: 2022,
        startMonth: 3,
        endYear: null,
        endMonth: null,
        current: true,
        bullets: "**Built** APIs\r\n\r\nImproved *reliability*",
        skillIds: ["s1", "missing-id"],
      },
      {
        id: "e2",
        role: "Mentor",
        company: "Code Club",
        location: "Amsterdam",
        descriptor: "Weekly workshops",
        volunteering: true,
        startYear: 2020,
        startMonth: null,
        endYear: 2021,
        endMonth: 12,
        current: false,
        bullets: "Coached students",
        skillIds: ["s1"],
      },
      {
        id: "e3",
        role: "Helper",
        company: "Local Shelter",
        location: "",
        descriptor: "",
        volunteering: true,
        startYear: 999,
        startMonth: 13,
        endYear: 2019,
        endMonth: 0,
        current: false,
        bullets: "",
        skillIds: [],
      },
    ];

    const parsed = jsonResumeSchema.parse(profileToJsonResume(profile, DEFAULT_PUBLIC_FIELDS));
    expect(parsed.work).toEqual([
      {
        name: "Acme",
        location: "Berlin",
        position: "Engineer",
        startDate: "2022-03",
        summary: "B2B SaaS",
        highlights: ["Built APIs", "Improved reliability"],
      },
    ]);
    expect(parsed.volunteer).toEqual([
      {
        organization: "Code Club",
        position: "Mentor",
        startDate: "2020",
        endDate: "2021-12",
        summary: "Weekly workshops",
        highlights: ["Coached students"],
      },
      {
        organization: "Local Shelter",
        position: "Helper",
        endDate: "2019",
      },
    ]);
    expect(parsed["x-dossier-air"]).toEqual({
      version: 1,
      work: [{ index: 0, skills: ["TypeScript"] }],
      volunteer: [{ index: 0, location: "Amsterdam", skills: ["TypeScript"] }],
    });
  });

  it("maps links, skips invalid URLs/emails, and falls back to portfolio as basics.url", () => {
    const profile = emptyProfile();
    profile.basics.email = "not-an-email";
    profile.basics.links = [
      { label: "GitHub", url: "https://github.com/jane" },
      { label: "Portfolio", url: "jane.dev" },
      { label: "Website", url: "https://second.example" },
      { label: "Bad", url: "javascript:alert(1)" },
      { label: "", url: "https://gitlab.com/jane" },
    ];

    const parsed = jsonResumeSchema.parse(profileToJsonResume(profile, DEFAULT_PUBLIC_FIELDS));
    expect(parsed.basics?.email).toBeUndefined();
    expect(parsed.basics?.url).toBe("https://jane.dev/");
    expect(parsed.basics?.profiles).toEqual([
      { network: "GitHub", url: "https://github.com/jane" },
      { network: "Website", url: "https://second.example/" },
      { network: "GitLab", url: "https://gitlab.com/jane" },
    ]);
  });

  it("maps skills by group, education notes, public certifications, public publications with DOIs, and public custom sections", () => {
    const profile = emptyProfile();
    profile.skills = [
      { id: "s1", name: "Go", group: "Backend" },
      { id: "s2", name: "Postgres", group: "Backend" },
      { id: "s3", name: "Docker", group: "" },
    ];
    profile.education = [
      {
        id: "ed1",
        degree: "MSc CS",
        school: "TU Delft",
        notes: "Cum laude",
        startYear: 2016,
        startMonth: 9,
        endYear: 2018,
        endMonth: 7,
        current: false,
      },
      {
        id: "ed2",
        degree: "BSc CS",
        school: "UvA",
        notes: "",
        startYear: 2013,
        startMonth: 9,
        endYear: 2016,
        endMonth: 6,
        current: true,
      },
    ];
    profile.certifications = [
      {
        id: "c1",
        name: "CKA",
        issuer: "CNCF",
        year: 2024,
        month: 5,
        expiryYear: 2027,
        expiryMonth: 5,
        credentialId: "LF-123",
        link: "https://training.linuxfoundation.org/cert",
        onResumes: true,
      },
      {
        id: "c2",
        name: "Hidden Cert",
        issuer: "Private",
        year: 2023,
        month: 1,
        expiryYear: null,
        expiryMonth: null,
        credentialId: "SECRET",
        link: "",
        onResumes: false,
      },
    ];
    profile.publications = [
      {
        id: "p1",
        citation: "Doe, J. (2024). *Fast APIs*.",
        link: "10.1000/xyz123",
        onResumes: true,
      },
      {
        id: "p2",
        citation: "Draft hidden paper",
        link: "",
        onResumes: false,
      },
    ];
    profile.customSections = [
      {
        id: "cs1",
        title: "Awards",
        format: "ENTRIES",
        countsAs: "EXTRA_ACTIVITIES",
        items: [
          {
            id: "i1",
            title: "Hackathon Winner",
            subtitle: "JSConf",
            startYear: 2024,
            startMonth: 6,
            endYear: null,
            endMonth: null,
            current: false,
            details: "First place",
            link: "example.com/award",
            onResumes: true,
          },
          {
            id: "i2",
            title: "Secret Draft",
            subtitle: "",
            startYear: null,
            startMonth: null,
            endYear: null,
            endMonth: null,
            current: false,
            details: "",
            link: "",
            onResumes: false,
          },
        ],
      },
    ];

    const parsed = jsonResumeSchema.parse(profileToJsonResume(profile, DEFAULT_PUBLIC_FIELDS));
    expect(parsed.skills).toEqual([
      { name: "Backend", keywords: ["Go", "Postgres"] },
      { name: "Skills", keywords: ["Docker"] },
    ]);
    expect(parsed.education).toEqual([
      { institution: "TU Delft", studyType: "MSc CS", startDate: "2016-09", endDate: "2018-07" },
      { institution: "UvA", studyType: "BSc CS", startDate: "2013-09" },
    ]);
    expect(parsed.certificates).toEqual([
      { name: "CKA", issuer: "CNCF", date: "2024-05", url: "https://training.linuxfoundation.org/cert" },
    ]);
    expect(parsed.publications).toEqual([
      { name: "Doe, J. (2024). Fast APIs.", url: "https://doi.org/10.1000/xyz123" },
    ]);
    expect(parsed["x-dossier-air"]).toEqual({
      version: 1,
      education: [{ index: 0, notes: "Cum laude" }],
      certificates: [{ index: 0, expiryDate: "2027-05", credentialId: "LF-123" }],
      customSections: [
        {
          title: "Awards",
          format: "ENTRIES",
          items: [
            {
              title: "Hackathon Winner",
              subtitle: "JSConf",
              startDate: "2024-06",
              details: "First place",
              url: "https://example.com/award",
            },
          ],
        },
      ],
    });
    const serialized = JSON.stringify(parsed);
    expect(serialized).not.toContain("Hidden Cert");
    expect(serialized).not.toContain("Draft hidden paper");
    expect(serialized).not.toContain("Secret Draft");
  });

  it("omits empty sections and x-dossier-air for an empty profile", () => {
    const parsed = jsonResumeSchema.parse(profileToJsonResume(emptyProfile(), DEFAULT_PUBLIC_FIELDS));
    expect(parsed).toEqual({
      $schema: JSON_RESUME_SCHEMA_URL,
      meta: { version: "v1.0.0" },
    });
  });

  it("omits work[].location and x-dossier-air.volunteer[].location when publicFields.location is false", () => {
    const profile = emptyProfile();
    profile.skills = [{ id: "s1", name: "TypeScript", group: "Languages" }];
    profile.experience = [
      {
        id: "e1",
        role: "Engineer",
        company: "Acme",
        location: "Berlin",
        descriptor: "",
        volunteering: false,
        startYear: 2022,
        startMonth: null,
        endYear: null,
        endMonth: null,
        current: true,
        bullets: "",
        skillIds: ["s1"],
      },
      {
        id: "e2",
        role: "Mentor",
        company: "Code Club",
        location: "Amsterdam",
        descriptor: "",
        volunteering: true,
        startYear: 2021,
        startMonth: null,
        endYear: 2022,
        endMonth: null,
        current: false,
        bullets: "",
        skillIds: [],
      },
    ];

    const parsed = jsonResumeSchema.parse(
      profileToJsonResume(profile, { ...DEFAULT_PUBLIC_FIELDS, location: false }),
    );
    expect(parsed.work?.[0]?.location).toBeUndefined();
    expect(parsed.volunteer?.[0]?.organization).toBe("Code Club");
    expect(parsed["x-dossier-air"]).toEqual({
      version: 1,
      work: [{ index: 0, skills: ["TypeScript"] }],
    });
  });

  it("hides every section listed in resumeSections.off, including summary, skills, languages, and custom sections", () => {
    const profile = emptyProfile();
    profile.basics.name = "Jane Doe";
    profile.basics.summary = "Summary text";
    profile.skills = [{ id: "s1", name: "TypeScript", group: "Languages" }];
    profile.languages = [{ id: "l1", name: "English", level: "NATIVE" }];
    profile.experience = [
      {
        id: "e1",
        role: "Engineer",
        company: "Acme",
        location: "Berlin",
        descriptor: "",
        volunteering: false,
        startYear: 2022,
        startMonth: null,
        endYear: null,
        endMonth: null,
        current: true,
        bullets: "",
        skillIds: ["s1"],
      },
      {
        id: "e2",
        role: "Mentor",
        company: "Code Club",
        location: "Amsterdam",
        descriptor: "",
        volunteering: true,
        startYear: 2021,
        startMonth: null,
        endYear: null,
        endMonth: null,
        current: true,
        bullets: "",
        skillIds: ["s1"],
      },
    ];
    profile.projects = [
      {
        id: "pr1",
        name: "Tidewater",
        link: "",
        startYear: 2023,
        startMonth: null,
        endYear: null,
        endMonth: null,
        current: true,
        bullets: "",
        skillIds: ["s1"],
      },
    ];
    profile.education = [
      {
        id: "ed1",
        degree: "MSc",
        school: "TU Delft",
        notes: "",
        startYear: 2016,
        startMonth: null,
        endYear: 2018,
        endMonth: null,
        current: false,
      },
    ];
    profile.certifications = [
      {
        id: "c1",
        name: "CKA",
        issuer: "CNCF",
        year: 2024,
        month: null,
        expiryYear: null,
        expiryMonth: null,
        credentialId: "",
        link: "",
        onResumes: true,
      },
    ];
    profile.publications = [{ id: "p1", citation: "Paper", link: "", onResumes: true }];
    profile.customSections = [
      {
        id: "cs1",
        title: "Hidden",
        format: "LINES",
        countsAs: "EXTRA_ACTIVITIES",
        items: [
          {
            id: "i1",
            title: "Secret item",
            subtitle: "",
            startYear: null,
            startMonth: null,
            endYear: null,
            endMonth: null,
            current: false,
            details: "",
            link: "",
            onResumes: true,
          },
        ],
      },
      {
        id: "cs2",
        title: "Visible",
        format: "LINES",
        countsAs: "EXTRA_ACTIVITIES",
        items: [
          {
            id: "i2",
            title: "Public item",
            subtitle: "",
            startYear: null,
            startMonth: null,
            endYear: null,
            endMonth: null,
            current: false,
            details: "",
            link: "",
            onResumes: true,
          },
        ],
      },
    ];

    const parsed = jsonResumeSchema.parse(
      profileToJsonResume(profile, DEFAULT_PUBLIC_FIELDS, {
        sections: {
          ...DEFAULT_SECTION_LAYOUT,
          off: [
            "summary",
            "experience",
            "volunteering",
            "projects",
            "education",
            "certifications",
            "publications",
            "skills",
            "languages",
            customKey("cs1"),
          ],
        },
      }),
    );

    expect(parsed.basics?.name).toBe("Jane Doe");
    expect(parsed.basics?.summary).toBeUndefined();
    expect(parsed.work).toBeUndefined();
    expect(parsed.volunteer).toBeUndefined();
    expect(parsed.projects).toBeUndefined();
    expect(parsed.education).toBeUndefined();
    expect(parsed.certificates).toBeUndefined();
    expect(parsed.publications).toBeUndefined();
    expect(parsed.skills).toBeUndefined();
    expect(parsed.languages).toBeUndefined();
    expect(parsed["x-dossier-air"]?.customSections).toEqual([
      { title: "Visible", format: "LINES", items: [{ title: "Public item" }] },
    ]);

    // Turning off only the top-level skills section keeps entry skills, matching ResumeDocument.
    const onlySkillsOff = jsonResumeSchema.parse(
      profileToJsonResume(profile, DEFAULT_PUBLIC_FIELDS, {
        sections: { ...DEFAULT_SECTION_LAYOUT, off: ["skills"] },
      }),
    );
    expect(onlySkillsOff.skills).toBeUndefined();
    expect(onlySkillsOff["x-dossier-air"]?.work).toEqual([{ index: 0, skills: ["TypeScript"] }]);
  });

  it("honors entrySkills and skillsOf for work, volunteer, and projects", () => {
    const profile = emptyProfile();
    profile.skills = [
      { id: "s1", name: "TypeScript", group: "Languages" },
      { id: "s2", name: "Go", group: "Languages" },
      { id: "s3", name: "PostgreSQL", group: "Data" },
    ];
    profile.experience = [
      {
        id: "e1",
        role: "Engineer",
        company: "Acme",
        location: "",
        descriptor: "",
        volunteering: false,
        startYear: 2022,
        startMonth: null,
        endYear: null,
        endMonth: null,
        current: true,
        bullets: "",
        skillIds: ["s1", "s2", "s3"],
      },
      {
        id: "e2",
        role: "Mentor",
        company: "Code Club",
        location: "Amsterdam",
        descriptor: "",
        volunteering: true,
        startYear: 2021,
        startMonth: null,
        endYear: null,
        endMonth: null,
        current: true,
        bullets: "",
        skillIds: ["s1", "s2"],
      },
    ];
    profile.projects = [
      {
        id: "pr1",
        name: "Tidewater",
        link: "",
        startYear: 2023,
        startMonth: null,
        endYear: null,
        endMonth: null,
        current: true,
        bullets: "",
        skillIds: ["s1", "s3"],
      },
    ];

    // Disabled globally via settings.entrySkills.
    const hiddenBySettings = jsonResumeSchema.parse(
      profileToJsonResume(profile, DEFAULT_PUBLIC_FIELDS, { entrySkills: false }),
    );
    expect(hiddenBySettings["x-dossier-air"]?.work).toBeUndefined();
    expect(hiddenBySettings["x-dossier-air"]?.volunteer).toEqual([{ index: 0, location: "Amsterdam" }]);
    expect(hiddenBySettings.projects?.[0]?.keywords).toBeUndefined();

    // Resume-level sections.entrySkills overrides settings.entrySkills.
    const hiddenBySection = jsonResumeSchema.parse(
      profileToJsonResume(profile, DEFAULT_PUBLIC_FIELDS, {
        entrySkills: true,
        sections: { ...DEFAULT_SECTION_LAYOUT, entrySkills: false },
      }),
    );
    expect(hiddenBySection["x-dossier-air"]?.work).toBeUndefined();
    expect(hiddenBySection.projects?.[0]?.keywords).toBeUndefined();

    const shownBySection = jsonResumeSchema.parse(
      profileToJsonResume(profile, DEFAULT_PUBLIC_FIELDS, {
        entrySkills: false,
        sections: {
          ...DEFAULT_SECTION_LAYOUT,
          entrySkills: true,
          skillsOf: {
            "experience:e1": ["s3", "s1", "unlinked-skill"],
            "experience:e2": [],
            "project:pr1": ["s3"],
          },
        },
      }),
    );
    expect(shownBySection["x-dossier-air"]?.work).toEqual([{ index: 0, skills: ["PostgreSQL", "TypeScript"] }]);
    expect(shownBySection["x-dossier-air"]?.volunteer).toEqual([{ index: 0, location: "Amsterdam" }]);
    expect(shownBySection.projects?.[0]?.keywords).toEqual(["PostgreSQL"]);
  });

  it("sorts linked skill names deterministically when skillsOf is not set", () => {
    const make = (order: string[]) => {
      const profile = emptyProfile();
      profile.skills = [
        { id: "s1", name: "Zod", group: "" },
        { id: "s2", name: "Astro", group: "" },
        { id: "s3", name: "Next.js", group: "" },
      ];
      profile.experience = [
        {
          id: "e1",
          role: "Engineer",
          company: "Acme",
          location: "",
          descriptor: "",
          volunteering: false,
          startYear: 2022,
          startMonth: null,
          endYear: null,
          endMonth: null,
          current: true,
          bullets: "",
          skillIds: order,
        },
        {
          id: "e2",
          role: "Mentor",
          company: "Club",
          location: "",
          descriptor: "",
          volunteering: true,
          startYear: 2021,
          startMonth: null,
          endYear: null,
          endMonth: null,
          current: true,
          bullets: "",
          skillIds: order,
        },
      ];
      profile.projects = [
        {
          id: "pr1",
          name: "Site",
          link: "",
          startYear: 2023,
          startMonth: null,
          endYear: null,
          endMonth: null,
          current: true,
          bullets: "",
          skillIds: order,
        },
      ];
      return profileToJsonResume(profile, DEFAULT_PUBLIC_FIELDS);
    };

    const a = make(["s1", "s3", "s2"]);
    const b = make(["s2", "s1", "s3"]);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a["x-dossier-air"]?.work).toEqual([{ index: 0, skills: ["Astro", "Next.js", "Zod"] }]);
    expect(a["x-dossier-air"]?.volunteer).toEqual([{ index: 0, skills: ["Astro", "Next.js", "Zod"] }]);
    expect(a.projects?.[0]?.keywords).toEqual(["Astro", "Next.js", "Zod"]);
  });

  it("strips Markdown from custom section LINES item titles to match ResumeDocument", () => {
    const profile = emptyProfile();
    profile.customSections = [
      {
        id: "cs-lines",
        title: "Talks",
        format: "LINES",
        countsAs: "EXTRA_ACTIVITIES",
        items: [
          {
            id: "i1",
            title: "**Keynote** at *JSConf*",
            subtitle: "",
            startYear: null,
            startMonth: null,
            endYear: null,
            endMonth: null,
            current: false,
            details: "",
            link: "https://example.com/talk",
            onResumes: true,
          },
        ],
      },
      {
        id: "cs-entries",
        title: "Awards",
        format: "ENTRIES",
        countsAs: "EXTRA_ACTIVITIES",
        items: [
          {
            id: "i2",
            title: "Winner *2024*",
            subtitle: "",
            startYear: null,
            startMonth: null,
            endYear: null,
            endMonth: null,
            current: false,
            details: "",
            link: "",
            onResumes: true,
          },
        ],
      },
    ];

    const parsed = jsonResumeSchema.parse(profileToJsonResume(profile, DEFAULT_PUBLIC_FIELDS));
    expect(parsed["x-dossier-air"]?.customSections).toEqual([
      {
        title: "Talks",
        format: "LINES",
        items: [{ title: "Keynote at JSConf", url: "https://example.com/talk" }],
      },
      {
        title: "Awards",
        format: "ENTRIES",
        items: [{ title: "Winner *2024*" }],
      },
    ]);
  });
});
