import "server-only";

import { loadProfile } from "@/lib/profile-data";
import { loadProfileSettings } from "@/lib/profiles";
import { loadSettings } from "@/lib/settings-data";
import { loadTheme } from "@/lib/theme-data";
import { BUILT_IN_THEMES } from "@/lib/themes";

import { applyPublicFields } from "./fields";
import { publicProfileId } from "./profile";

/**
 * What the Latest resume is printed from: the Public profile with the Public
 * fields applied, in the Visitor theme, with that profile's own sections and
 * language. References are other people's details and are never printed.
 */
export async function loadPublicResumeDocument() {
  const settings = await loadSettings();
  const profileId = await publicProfileId(settings);
  if (!profileId) throw new Error("The Public profile no longer exists.");
  const [profile, own, theme] = await Promise.all([loadProfile(profileId), loadProfileSettings(profileId), loadTheme(settings.visitorThemeId)]);
  return {
    profile: applyPublicFields(profile, settings.publicFields),
    theme: theme ?? BUILT_IN_THEMES[0],
    paper: settings.paper,
    includeReferences: false,
    entrySkills: settings.entrySkills,
    sections: own.resumeSections,
    language: own.resumeLanguage,
  };
}
