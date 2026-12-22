import "server-only";

import { loadProfile } from "@/lib/profile-data";
import { loadProfileSettings } from "@/lib/profiles";
import { curatedProfile } from "@/lib/resume-selection";
import { loadSettings } from "@/lib/settings-data";
import { loadTheme } from "@/lib/theme-data";
import { BUILT_IN_THEMES } from "@/lib/themes";

import { applyPublicFields } from "./fields";
import { publicProfileId } from "./profile";

/**
 * What the Latest resume is printed from: the Public profile's Base resume (#88),
 * in its theme, with the items the Owner chose in their order and its own
 * sections and language, and only the Public fields. References are other people's details and are never printed.
 */
export async function loadPublicResumeDocument() {
  const settings = await loadSettings();
  const profileId = await publicProfileId(settings);
  if (!profileId) throw new Error("The Public profile no longer exists.");
  const [profile, own] = await Promise.all([loadProfile(profileId), loadProfileSettings(profileId)]);
  const theme = await loadTheme(own.baseThemeId);
  return {
    profile: applyPublicFields(curatedProfile(profile, own.baseSelection), settings.publicFields),
    theme: theme ?? BUILT_IN_THEMES[0],
    paper: settings.paper,
    includeReferences: false,
    entrySkills: settings.entrySkills,
    sections: own.resumeSections,
    language: own.resumeLanguage,
  };
}
