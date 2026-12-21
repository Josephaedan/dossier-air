import { describe, expect, it } from "vitest";

import { SETTINGS_GROUPS, SETTINGS_SECTIONS, settingsSectionFromParam, settingsSectionHref } from "./sections";

describe("settings sections", () => {
  it("reads the section from the URL, opening the overview without one (ST1)", () => {
    expect(settingsSectionFromParam("data")).toBe("data");
    expect(settingsSectionFromParam("ai")).toBe("ai");
    expect(settingsSectionFromParam(undefined)).toBe("overview");
    expect(settingsSectionFromParam("nope")).toBe("overview");
    expect(settingsSectionFromParam(["about", "data"])).toBe("overview");
    // The MCP connector's old name (#281).
    expect(settingsSectionFromParam("claude")).toBe("connector");
  });

  it("links to a section, and to the overview", () => {
    expect(settingsSectionHref("documents")).toBe("/settings?section=documents");
    expect(settingsSectionHref("overview")).toBe("/settings");
  });

  it("groups every section once, in the sections' order (E34)", () => {
    expect(SETTINGS_GROUPS.flatMap((group) => group.sections)).toEqual(SETTINGS_SECTIONS.map((section) => section.id));
  });

  it("has the Public resume with the connected services, after the MCP connector (#15)", () => {
    expect(SETTINGS_GROUPS.find((group) => group.sections.includes("public"))).toMatchObject({ label: "Connected", sections: ["google", "notifications", "connector", "public"] });
    expect(settingsSectionFromParam("public")).toBe("public");
    expect(settingsSectionHref("public")).toBe("/settings?section=public");
  });

  it("has Prompts with what's written, after Documents (E39-3)", () => {
    expect(SETTINGS_GROUPS.find((group) => group.sections.includes("prompts"))).toMatchObject({ label: "Writing", sections: ["ai", "documents", "prompts", "scoring"] });
    expect(settingsSectionFromParam("prompts")).toBe("prompts");
    expect(settingsSectionHref("prompts")).toBe("/settings?section=prompts");
  });
});
