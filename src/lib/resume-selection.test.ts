import { describe, expect, it } from "vitest";

import { demoProfile } from "./demo-profile";
import type { ProfileData } from "./profile";
import { resumeContent, sectionsWithContent } from "./resume-content";
import {
  bulletRows,
  curatedProfile,
  EMPTY_SELECTION,
  hideBullet,
  hideItems,
  itemKeyOfUnit,
  itemRows,
  moveBullets,
  moveItems,
  resetBulletOrder,
  resetItemOrder,
  resumeSelectionSchema,
  showBullet,
  showItem,
  translatedBullets,
} from "./resume-selection";

const profile = demoProfile();
const [first, second] = profile.experience;
const keys = profile.experience.map((entry) => `experience:${entry.id}`);
const roles = (of: ProfileData) => of.experience.map((entry) => entry.id);
const withBullets = (bullets: string): ProfileData => ({ ...profile, experience: [{ ...first, bullets }, ...profile.experience.slice(1)] });
const unit = keys[0];

describe("what's on the Base resume (#88)", () => {
  it("is everything in the profile's order until something is chosen", () => {
    expect(resumeContent(curatedProfile(profile, EMPTY_SELECTION))).toEqual(resumeContent(profile));
  });

  it("hides items of every kind, leaves the profile alone, and puts them back", () => {
    const custom = { id: "s1", title: "Awards", format: "ENTRIES" as const, countsAs: "EXTRA_ACTIVITIES" as const, items: ["a", "b"].map((id) => ({ id, title: id, subtitle: "", details: "One\nTwo", link: "", onResumes: true, startYear: null, startMonth: null, endYear: null, endMonth: null, current: false })) };
    const full = { ...profile, customSections: [custom], references: [{ id: "r1", name: "Ann", relation: "", company: "", email: "", phone: "" }] };
    const before = structuredClone(full);
    const hidden = [keys[0], `project:${full.projects[0].id}`, `education:${full.education[0].id}`, `certification:${full.certifications[0].id}`, `publication:${full.publications[0].id}`, "reference:r1", `skill:${full.skills[0].id}`, `language:${full.languages[0].id}`, "item:a"];
    const selection = hideItems(EMPTY_SELECTION, hidden);
    const curated = curatedProfile(full, selection);
    expect(roles(curated)).toEqual(roles(full).slice(1));
    for (const list of ["projects", "education", "certifications", "publications", "references", "skills", "languages"] as const) expect(curated[list], list).toHaveLength(full[list].length - 1);
    expect(curated.customSections[0].items.map((item) => item.id)).toEqual(["b"]);
    expect(full).toEqual(before);
    expect(curatedProfile(full, hidden.reduce(showItem, selection))).toEqual(curatedProfile(full, EMPTY_SELECTION));
  });

  it("leaves no heading for a section whose items are all hidden", () => {
    const content = resumeContent(curatedProfile(profile, hideItems(EMPTY_SELECTION, profile.projects.map((entry) => `project:${entry.id}`))));
    expect(sectionsWithContent(content)).not.toContain("projects");
  });

  it("orders a section's items for this resume only, and goes back to the profile's order", () => {
    const moved = moveItems(EMPTY_SELECTION, profile, "experience", [keys[1], keys[0], ...keys.slice(2)]);
    expect(roles(curatedProfile(profile, moved)).slice(0, 2)).toEqual([second.id, first.id]);
    expect(itemRows(profile, moved).experience.map((row) => row.key).slice(0, 2)).toEqual([keys[1], keys[0]]);
    expect(roles(curatedProfile(profile, resetItemOrder(moved, "experience")))).toEqual(roles(profile));
  });

  it("keeps the places of hidden items when the others move", () => {
    const hidden = hideItems(EMPTY_SELECTION, [keys[0]]);
    const moved = moveItems(hidden, profile, "experience", [...keys.slice(1)].reverse());
    expect(itemRows(profile, moved).experience.map((row) => row.key)).toEqual([keys[0], ...[...keys.slice(1)].reverse()]);
  });

  it("shows what's added to the profile later where the profile has it, and ignores what's gone", () => {
    const moved = hideItems(moveItems(EMPTY_SELECTION, profile, "experience", [...keys].reverse()), ["experience:gone"]);
    const added = { ...profile, experience: [{ ...first, id: "new" }, ...profile.experience.slice(1)] };
    expect(roles(curatedProfile(added, moved))).toEqual(["new", ...roles(profile).slice(1).reverse()]);
  });

  it("moves skills within their group", () => {
    const skills = [{ id: "a", name: "A", group: "" }, { id: "b", name: "B", group: "" }, { id: "c", name: "C", group: "Tools" }];
    const moved = moveItems(EMPTY_SELECTION, { ...profile, skills }, "skills", ["skill:b", "skill:a"]);
    expect(resumeContent(curatedProfile({ ...profile, skills }, moved)).skills).toBe("B · A\nTools: C");
  });

  it("knows the item a part of the preview is", () => {
    expect(itemKeyOfUnit("experience:x")).toBe("experience:x");
    expect(itemKeyOfUnit("custom-entry:x")).toBe("item:x");
    expect(itemKeyOfUnit("custom-line:x")).toBe("item:x");
    for (const id of ["summary", "skills", "languages", "custom-inline:x"]) expect(itemKeyOfUnit(id)).toBeNull();
  });
});

describe("a role's bullets on the Base resume (#88)", () => {
  const three = withBullets("Led the redesign of the claims dashboard\nCut support tickets by a third\nMentored two junior designers");
  const shown = (of: ProfileData, selection = EMPTY_SELECTION) => curatedProfile(of, selection).experience[0].bullets.split("\n");

  it("hides one, puts it back, and moves them", () => {
    const hidden = hideBullet(EMPTY_SELECTION, three, unit, 1);
    expect(shown(three, hidden)).toEqual(["Led the redesign of the claims dashboard", "Mentored two junior designers"]);
    expect(shown(three, showBullet(hidden, three, unit, 1))).toEqual(shown(three));
    const moved = moveBullets(hidden, three, unit, [2, 0]);
    expect(shown(three, moved)).toEqual(["Mentored two junior designers", "Led the redesign of the claims dashboard"]);
    expect(shown(three, resetBulletOrder(moved, three, unit))).toEqual(["Led the redesign of the claims dashboard", "Mentored two junior designers"]);
  });

  it("keeps a hidden bullet hidden when it's edited or moved in the profile, and hides no other", () => {
    const hidden = hideBullet(EMPTY_SELECTION, three, unit, 1);
    const edited = withBullets("Mentored two junior designers\nLed the redesign of the claims dashboard\nCut support tickets by **a third** in six months");
    expect(shown(edited, hidden)).toEqual(["Mentored two junior designers", "Led the redesign of the claims dashboard"]);
  });

  it("shows a new bullet where the profile has it, and doesn't hide it in a deleted one's stead", () => {
    const hidden = hideBullet(EMPTY_SELECTION, three, unit, 1);
    const replaced = withBullets("Led the redesign of the claims dashboard\nBuilt a design system used by nine teams\nMentored two junior designers");
    expect(shown(replaced, hidden)).toEqual(replaced.experience[0].bullets.split("\n"));
  });

  it("tells two bullets that say the same apart by count", () => {
    const twice = withBullets("Same\nSame");
    expect(shown(twice, hideBullet(EMPTY_SELECTION, twice, unit, 0))).toEqual(["Same"]);
  });

  it("carries the choices over to a translation, line by line", () => {
    const hidden = hideBullet(EMPTY_SELECTION, three, unit, 1);
    const spanish = "Uno\nDos\nTres";
    const carried = translatedBullets(hidden, three, new Map([[unit, spanish]]));
    expect(shown(withBullets(spanish), carried)).toEqual(["Uno", "Tres"]);
  });

  it("lists every bullet, hidden ones too, by its place in the profile", () => {
    expect(bulletRows(hideBullet(EMPTY_SELECTION, three, unit, 1), three, unit).map(({ index, hidden }) => [index, hidden])).toEqual([[0, false], [1, true], [2, false]]);
  });
});

it("reads its own stored form back", () => {
  const selection = hideBullet(hideItems(EMPTY_SELECTION, ["project:x"]), profile, unit, 0);
  expect(resumeSelectionSchema.parse(JSON.parse(JSON.stringify(selection)))).toEqual(selection);
});
