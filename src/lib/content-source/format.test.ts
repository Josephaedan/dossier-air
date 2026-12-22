import { describe, expect, it } from "vitest";

import {
  contentKindForPath,
  keepOriginalBody,
  parseFrontmatter,
  parsePortfolioFiles,
  serializeAchievement,
  serializeEducation,
  serializeExperience,
  serializeFrontmatter,
  serializeProject,
  serializeTechnology,
} from "./format";

describe("content-source frontmatter and portfolio format (#22)", () => {
  it("parses YAML frontmatter with strings, quoted strings, numbers, booleans, inline and block arrays", () => {
    const md = [
      "---",
      'role: "Staff Engineer: Platform"',
      "company: Acme Corp",
      "startDate: Jan 2022",
      "endDate: Present",
      "volunteering: false",
      "order: 2",
      "technologies:",
      "  - typescript",
      "  - postgres",
      "tags: [backend, platform]",
      "customField: keep-me",
      "---",
      "",
      "- Led the platform migration",
      "- Cut p99 latency by 40%",
    ].join("\n");

    const parsed = parseFrontmatter(md);
    expect(parsed.data).toEqual({
      role: "Staff Engineer: Platform",
      company: "Acme Corp",
      startDate: "Jan 2022",
      endDate: "Present",
      volunteering: false,
      order: 2,
      technologies: ["typescript", "postgres"],
      tags: ["backend", "platform"],
      customField: "keep-me",
    });
    expect(parsed.body).toBe("- Led the platform migration\n- Cut p99 latency by 40%");
  });

  it("handles CRLF line endings and files without frontmatter", () => {
    const parsed = parseFrontmatter("---\r\ntitle: Hello\r\n---\r\n\r\nLine one\r\n");
    expect(parsed).toEqual({ data: { title: "Hello" }, body: "Line one" });
    expect(parseFrontmatter("Just body text")).toEqual({ data: {}, body: "Just body text" });
  });

  it("serializes frontmatter and round-trips through parseFrontmatter", () => {
    const out = serializeFrontmatter(
      {
        role: "Staff Engineer: Platform",
        company: "Acme Corp",
        startDate: "2022-01",
        endDate: "Present",
        volunteering: true,
        order: 1,
        technologies: ["typescript", "postgres"],
        note: 'Quoted "value"',
      },
      "- Built things\n- Shipped fast",
    );
    expect(parseFrontmatter(out)).toEqual({
      data: {
        role: "Staff Engineer: Platform",
        company: "Acme Corp",
        startDate: "2022-01",
        endDate: "Present",
        volunteering: true,
        order: 1,
        technologies: ["typescript", "postgres"],
        note: 'Quoted "value"',
      },
      body: "- Built things\n- Shipped fast",
    });
  });

  it("parses all five content kinds and preserves raw dates, technology metadata, and extra keys", () => {
    const parsed = parsePortfolioFiles([
      {
        path: "content/experience/acme.md",
        sha: "sha-exp",
        content: [
          "---",
          "role: Senior Engineer",
          "company: Acme",
          "location: Remote",
          "descriptor: Payments startup",
          "startDate: Jan 2022",
          "endDate: Present",
          "technologies: [typescript, postgres]",
          "featured: true",
          "---",
          "- Built billing API",
          "- Mentored 4 engineers",
        ].join("\n"),
      },
      {
        path: "content/projects/dossier-air.md",
        sha: "sha-proj",
        content: [
          "---",
          "name: Dossier Air",
          "link: https://github.com/example/dossier-air",
          "startDate: Summer 2021",
          "endDate: 2022-03",
          "technologies: [typescript]",
          "---",
          "- Serverless resume tool",
        ].join("\n"),
      },
      {
        path: "content/education/state-u.md",
        sha: "sha-edu",
        content: [
          "---",
          "degree: BSc Computer Science",
          "school: State University",
          "startDate: 2016",
          "endDate: 2020",
          "---",
          "Graduated with honors",
        ].join("\n"),
      },
      {
        path: "content/achievements/award.md",
        sha: "sha-ach",
        content: [
          "---",
          "title: Open Source Award",
          "subtitle: Maintainers Summit",
          "date: Oct 2023",
          "link: https://example.com/award",
          "---",
          "- Recognized for developer tooling",
        ].join("\n"),
      },
      {
        path: "content/technologies/typescript.json",
        sha: "sha-tech",
        content: JSON.stringify({
          name: "TypeScript",
          subtitle: "Typed JavaScript at scale",
          link: "https://www.typescriptlang.org",
          group: "Languages",
          icon: "ts-logo",
        }),
      },
      {
        path: "content/README.md",
        content: "# Ignore non-content files",
      },
    ]);

    expect(parsed.warnings).toEqual([]);
    expect(parsed.experience).toHaveLength(1);
    expect(parsed.experience[0]).toMatchObject({
      path: "content/experience/acme.md",
      sha: "sha-exp",
      role: "Senior Engineer",
      company: "Acme",
      location: "Remote",
      descriptor: "Payments startup",
      volunteering: false,
      startYear: 2022,
      startMonth: 1,
      endYear: null,
      endMonth: null,
      current: true,
      bullets: "Built billing API\nMentored 4 engineers",
      technologies: ["typescript", "postgres"],
      meta: {
        rawStart: "Jan 2022",
        rawEnd: "Present",
        extra: { featured: true },
      },
    });

    expect(parsed.projects[0]).toMatchObject({
      path: "content/projects/dossier-air.md",
      name: "Dossier Air",
      link: "https://github.com/example/dossier-air",
      startYear: 2021,
      startMonth: 6,
      endYear: 2022,
      endMonth: 3,
      current: false,
      bullets: "Serverless resume tool",
      technologies: ["typescript"],
      meta: { rawStart: "Summer 2021", rawEnd: "2022-03" },
    });

    expect(parsed.education[0]).toMatchObject({
      path: "content/education/state-u.md",
      degree: "BSc Computer Science",
      school: "State University",
      startYear: 2016,
      startMonth: null,
      endYear: 2020,
      endMonth: null,
      notes: "Graduated with honors",
      meta: { rawStart: "2016", rawEnd: "2020" },
    });

    expect(parsed.achievements[0]).toMatchObject({
      path: "content/achievements/award.md",
      title: "Open Source Award",
      subtitle: "Maintainers Summit",
      startYear: 2023,
      startMonth: 10,
      link: "https://example.com/award",
      details: "Recognized for developer tooling",
      meta: { rawDate: "Oct 2023" },
    });

    expect(parsed.technologies[0]).toMatchObject({
      path: "content/technologies/typescript.json",
      slug: "typescript",
      name: "TypeScript",
      subtitle: "Typed JavaScript at scale",
      link: "https://www.typescriptlang.org",
      group: "Languages",
      meta: {
        slug: "typescript",
        subtitle: "Typed JavaScript at scale",
        link: "https://www.typescriptlang.org",
        extra: { icon: "ts-logo" },
      },
    });
  });

  it("warns on malformed technology JSON without aborting other files and records skippedPaths", () => {
    const parsed = parsePortfolioFiles([
      { path: "content/technologies/broken.json", content: "{ not json" },
      { path: "content/technologies/ok.json", content: JSON.stringify({ name: "React" }) },
    ]);
    expect(parsed.technologies).toHaveLength(1);
    expect(parsed.technologies[0].name).toBe("React");
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toContain("broken.json");
    expect(parsed.skippedPaths).toEqual(["content/technologies/broken.json"]);
  });

  it("skips unparseable markdown and JSON files with path and reason while valid files still parse (#23)", () => {
    const parsed = parsePortfolioFiles([
      {
        path: "content/experience/no-frontmatter.md",
        content: "- Just bullets without frontmatter",
      },
      {
        path: "content/experience/unclosed-fence.md",
        content: "---\nrole: Engineer\ncompany: Acme\n- Forgot closing fence",
      },
      {
        path: "content/experience/bad-yaml-line.md",
        content: "---\nrole: Engineer\nthis is not valid yaml\ncompany: Acme\n---\n- Bullet",
      },
      {
        path: "content/experience/unclosed-array.md",
        content: "---\nrole: Engineer\ncompany: Acme\ntechnologies: [typescript, rust\n---\n- Bullet",
      },
      {
        path: "content/experience/bad-quote.md",
        content: '---\nrole: "bad \\x escape"\ncompany: Acme\n---\n- Bullet',
      },
      {
        path: "content/experience/unterminated-quote.md",
        content: '---\nrole: "Engineer\ncompany: Acme\n---\n- Bullet',
      },
      {
        path: "content/experience/empty-required.md",
        content: "---\nlocation: Remote\n---\n- No role or company",
      },
      {
        path: "content/projects/no-name.md",
        content: "---\nlink: https://example.com\n---\n- No project name",
      },
      {
        path: "content/education/empty-edu.md",
        content: "---\nstartDate: 2020\n---\nJust notes",
      },
      {
        path: "content/achievements/no-title.md",
        content: "---\nsubtitle: Summit\ndate: 2023\n---\n- No title",
      },
      {
        path: "content/technologies/bad-json.json",
        content: "{ broken",
      },
      {
        path: "content/technologies/array.json",
        content: '["not", "an", "object"]',
      },
      {
        path: "content/technologies/no-name.json",
        content: JSON.stringify({ group: "Languages" }),
      },
      {
        path: "content/technologies/numeric-name.json",
        content: JSON.stringify({ name: 123 }),
      },
      {
        path: "content/experience/stray-list.md",
        content: "---\n- orphan item\nrole: Eng\ncompany: Acme\n---\n- Bullet",
      },
      {
        path: "content/experience/non-string-role.md",
        content: "---\nrole: 123\ncompany: true\n---\n- Bullet",
      },
      {
        path: "content/projects/array-name.md",
        content: "---\nname: [a, b]\n---\n- Bullet",
      },
      {
        path: "content/education/non-string-edu.md",
        content: "---\ndegree: 42\nschool: false\n---\nNotes",
      },
      {
        path: "content/achievements/numeric-title.md",
        content: "---\ntitle: 99\n---\n- Bullet",
      },
      // Valid files that must still parse cleanly
      {
        path: "content/experience/valid.md",
        content: "---\nrole: Staff Engineer\ncompany: Acme\n---\n- Shipped it",
      },
      {
        path: "content/technologies/valid.json",
        content: JSON.stringify({ name: "TypeScript", group: "Languages" }),
      },
    ]);

    expect(parsed.experience.map((e) => e.path)).toEqual(["content/experience/valid.md"]);
    expect(parsed.technologies.map((t) => t.path)).toEqual(["content/technologies/valid.json"]);
    expect(parsed.projects).toEqual([]);
    expect(parsed.education).toEqual([]);
    expect(parsed.achievements).toEqual([]);

    const expectedSkipped = [
      "content/experience/no-frontmatter.md",
      "content/experience/unclosed-fence.md",
      "content/experience/bad-yaml-line.md",
      "content/experience/unclosed-array.md",
      "content/experience/bad-quote.md",
      "content/experience/unterminated-quote.md",
      "content/experience/empty-required.md",
      "content/projects/no-name.md",
      "content/education/empty-edu.md",
      "content/achievements/no-title.md",
      "content/technologies/bad-json.json",
      "content/technologies/array.json",
      "content/technologies/no-name.json",
      "content/technologies/numeric-name.json",
      "content/experience/stray-list.md",
      "content/experience/non-string-role.md",
      "content/projects/array-name.md",
      "content/education/non-string-edu.md",
      "content/achievements/numeric-title.md",
    ];
    expect(parsed.skippedPaths).toEqual(expectedSkipped);
    expect(parsed.skippedFiles.map((f) => f.path)).toEqual(expectedSkipped);
    for (const skipped of parsed.skippedFiles) {
      expect(skipped.reason.length).toBeGreaterThan(0);
      expect(parsed.warnings.some((w) => w.includes(skipped.path) && w.includes(skipped.reason))).toBe(true);
    }
  });

  it("enforces strict <content-path>/<kind>/<file> depth and case-insensitive extensions", () => {
    expect(contentKindForPath("content/experience/acme.md", "content")).toBe("experience");
    expect(contentKindForPath("content/experience/acme.MD", "content")).toBe("experience");
    expect(contentKindForPath("content/technologies/ts.JSON", "content")).toBe("technologies");
    expect(contentKindForPath("apps/web/content/experience/acme.md", "apps/web/content")).toBe("experience");
    expect(contentKindForPath("experience/acme.md", "")).toBe("experience");

    expect(contentKindForPath("content/archive/experience/old.md", "content")).toBeNull();
    expect(contentKindForPath("content/experience/sub/old.md", "content")).toBeNull();
    expect(contentKindForPath("content/archive/experience/old.md")).toBeNull();
    expect(contentKindForPath("content/experience/sub/old.md")).toBeNull();
    expect(contentKindForPath("other/experience/acme.md", "content")).toBeNull();
    expect(contentKindForPath("content/experience/acme.txt", "content")).toBeNull();
  });

  it("treats empty frontmatter scalar as empty string unless followed by list items", () => {
    const md = [
      "---",
      "subtitle:",
      "company: Acme Corp",
      "technologies:",
      "  - typescript",
      "notes:",
      "---",
    ].join("\n");
    const parsed = parseFrontmatter(md);
    expect(parsed.data).toEqual({
      subtitle: "",
      company: "Acme Corp",
      technologies: ["typescript"],
      notes: "",
    });
  });

  it("preserves order/sort keys and achievement date: Present on round-trip write-back", () => {
    const parsed = parsePortfolioFiles([
      {
        path: "content/experience/acme.md",
        content: "---\nrole: Eng\ncompany: Acme\norder: 0\n---\n- Work",
      },
      {
        path: "content/projects/proj.md",
        content: "---\nname: Proj\nsort: 3\n---\n- Built",
      },
      {
        path: "content/education/edu.md",
        content: "---\ndegree: BSc\nschool: U\norder: 2\n---\nNotes",
      },
      {
        path: "content/achievements/present.md",
        content: "---\ntitle: Ongoing Honor\ndate: Present\norder: 1\n---\n- Active",
      },
      {
        path: "content/technologies/ts.json",
        content: JSON.stringify({ name: "TypeScript", order: 0 }),
      },
    ]);

    expect(parseFrontmatter(serializeExperience(parsed.experience[0], [], parsed.experience[0].meta)).data.order).toBe(0);
    expect(parseFrontmatter(serializeProject(parsed.projects[0], [], parsed.projects[0].meta)).data.sort).toBe(3);
    expect(parseFrontmatter(serializeEducation(parsed.education[0], parsed.education[0].meta)).data.order).toBe(2);
    const achData = parseFrontmatter(serializeAchievement(parsed.achievements[0], parsed.achievements[0].meta)).data;
    expect(achData.order).toBe(1);
    expect(achData.date).toBe("Present");
    expect(JSON.parse(serializeTechnology(parsed.technologies[0], parsed.technologies[0].meta)).order).toBe(0);
  });

  it("serializes all five kinds back with raw dates, technology metadata, and extra keys preserved", () => {
    const exp = serializeExperience(
      {
        role: "Staff Engineer",
        company: "Acme",
        location: "Remote",
        descriptor: "Payments startup",
        volunteering: false,
        startYear: 2022,
        startMonth: 1,
        endYear: null,
        endMonth: null,
        current: true,
        bullets: "Built billing API\nMentored 4 engineers",
      },
      ["typescript", "postgres"],
      { rawStart: "Jan 2022", rawEnd: "Present", extra: { featured: true } },
    );
    const expParsed = parseFrontmatter(exp);
    expect(expParsed.data).toMatchObject({
      role: "Staff Engineer",
      company: "Acme",
      startDate: "Jan 2022",
      endDate: "Present",
      technologies: ["typescript", "postgres"],
      featured: true,
    });

    const proj = serializeProject(
      {
        name: "Dossier Air",
        link: "https://github.com/example/dossier-air",
        startYear: 2021,
        startMonth: 6,
        endYear: 2022,
        endMonth: 3,
        current: false,
        bullets: "Serverless resume tool",
      },
      ["typescript"],
      { rawStart: "Summer 2021", rawEnd: "2022-03" },
    );
    expect(parseFrontmatter(proj).data).toMatchObject({
      name: "Dossier Air",
      startDate: "Summer 2021",
      endDate: "2022-03",
      technologies: ["typescript"],
    });

    const edu = serializeEducation(
      {
        degree: "BSc Computer Science",
        school: "State University",
        startYear: 2016,
        startMonth: null,
        endYear: 2020,
        endMonth: null,
        current: false,
        notes: "Graduated with honors",
      },
      { rawStart: "2016", rawEnd: "2020" },
    );
    expect(parseFrontmatter(edu).data).toMatchObject({ startDate: "2016", endDate: "2020" });

    const ach = serializeAchievement(
      {
        title: "Open Source Award",
        subtitle: "Maintainers Summit",
        startYear: 2023,
        startMonth: 10,
        endYear: null,
        endMonth: null,
        current: false,
        details: "Recognized for developer tooling",
        link: "https://example.com/award",
      },
      { rawDate: "Oct 2023" },
    );
    expect(parseFrontmatter(ach).data).toMatchObject({ date: "Oct 2023", subtitle: "Maintainers Summit" });

    const tech = JSON.parse(
      serializeTechnology(
        { name: "TypeScript", group: "Languages" },
        { slug: "typescript", subtitle: "Typed JavaScript at scale", link: "https://www.typescriptlang.org", extra: { icon: "ts-logo" } },
      ),
    );
    expect(tech).toEqual({
      name: "TypeScript",
      subtitle: "Typed JavaScript at scale",
      link: "https://www.typescriptlang.org",
      group: "Languages",
      icon: "ts-logo",
    });
  });
});

describe("keepOriginalBody (#24)", () => {
  const original = "---\nrole: Engineer\ncompany: Acme\nfeatured: true\n---\n\nBuilt things that matter:\n\n- Built the sync engine\n  with nested detail\n- Cut CI time\n";

  it("keeps the file's own body when only the frontmatter was edited", () => {
    const edited = serializeExperience(
      { role: "Staff Engineer", company: "Acme", location: "", descriptor: "", volunteering: false, startYear: null, startMonth: null, endYear: null, endMonth: null, current: false, bullets: "Built things that matter:\nBuilt the sync engine\nwith nested detail\nCut CI time" },
      [],
      { extra: { featured: true } },
    );
    const kept = keepOriginalBody(edited, original, "experience");
    expect(kept).toContain("role: Staff Engineer");
    expect(kept).toContain("featured: true");
    expect(kept).toContain("Built things that matter:");
    expect(kept).toContain("  with nested detail");
  });

  it("writes the new body when the bullets changed", () => {
    const edited = serializeExperience(
      { role: "Engineer", company: "Acme", location: "", descriptor: "", volunteering: false, startYear: null, startMonth: null, endYear: null, endMonth: null, current: false, bullets: "Something new" },
      [],
    );
    expect(keepOriginalBody(edited, original, "experience")).toBe(edited);
    expect(keepOriginalBody(edited, null, "experience")).toBe(edited);
    expect(keepOriginalBody("{}", original, "technologies")).toBe("{}");
  });
});

describe("keepOriginalBody when a bullet changed (#24)", () => {
  const fields = { location: "", descriptor: "", volunteering: false, startYear: null, startMonth: null, endYear: null, endMonth: null, current: false };
  const serialized = (bullets: string) => serializeExperience({ role: "Engineer", company: "Acme", ...fields, bullets }, []);
  const file = (body: string) => `---\nrole: Engineer\ncompany: Acme\n---\n\n${body}\n`;
  const bodyOf = (content: string) => content.slice(content.indexOf("\n---", 3) + 6);

  it("keeps the prose above the bullets as it was written", () => {
    const kept = keepOriginalBody(serialized("Intro paragraph\na\nb changed"), file("Intro paragraph\n- a\n- b"), "experience");
    expect(bodyOf(kept)).toBe("Intro paragraph\n- a\n- b changed\n");
  });

  it("keeps blank lines between lines that stay", () => {
    const kept = keepOriginalBody(serialized("Intro\na\nb changed"), file("Intro\n\n- a\n\n- b"), "experience");
    expect(bodyOf(kept)).toBe("Intro\n\n- a\n\n- b changed\n");
  });

  it("keeps * bullets as they were and gives a changed line the marker it had", () => {
    const kept = keepOriginalBody(serialized("a\nb changed"), file("* a\n* b"), "experience");
    expect(bodyOf(kept)).toBe("* a\n* b changed\n");
  });

  it("keeps indented and nested lines that stay", () => {
    const kept = keepOriginalBody(serialized("a\nnested detail\nb changed"), file("- a\n  nested detail\n- b"), "experience");
    expect(bodyOf(kept)).toBe("- a\n  nested detail\n- b changed\n");
  });

  it("drops a removed line, and adds a new one as a bullet", () => {
    expect(bodyOf(keepOriginalBody(serialized("Intro\nb"), file("Intro\n- a\n- b"), "experience"))).toBe("Intro\n- b\n");
    expect(bodyOf(keepOriginalBody(serialized("Intro\na\nb\nc"), file("Intro\n- a\n- b"), "experience"))).toBe("Intro\n- a\n- b\n- c\n");
  });

  it("is read back as the same bullets whatever changed", () => {
    const kept = keepOriginalBody(serialized("Intro paragraph\nnew first\nb changed"), file("Intro paragraph\n- a\n  nested\n- b"), "experience");
    const parsed = parseFrontmatter(kept);
    expect(parsed.body.split("\n").map((line) => line.trim().replace(/^[-*]\s+/, "")).filter(Boolean)).toEqual(["Intro paragraph", "new first", "b changed"]);
  });
});
