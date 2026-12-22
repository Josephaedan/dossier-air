import "server-only";

import { clearProposals } from "@/lib/content-source/proposals";
import { logServerError } from "@/lib/log";
import { loadSettings, saveSettings } from "@/lib/settings-data";
import type { SettingsData } from "@/lib/settings";

import type { PublicFields } from "./fields";
import { removeLatestResume, renderLatestResume } from "./latest";
import { publicProfileId } from "./profile";
import { onPublicProfileChanged } from "./webhook-job";

/** What the Owner can change about the Public resume at once. */
export type PublicResumeChange = Partial<{
  on: boolean;
  /** The Public profile; null for the first one. */
  profileId: string | null;
  fields: PublicFields;
  themeId: string;
  budgetUsd: number;
}>;

/** The settings the Latest resume is made from. */
const madeFrom = (settings: SettingsData) => JSON.stringify([settings.publicProfileId, settings.publicFields, settings.visitorThemeId]);
/** The settings the Content API (and Portfolio webhooks) depend on. */
const profileMadeFrom = (settings: SettingsData) => JSON.stringify([settings.publicProfileId, settings.publicFields]);

/**
 * Saves a change to the Public resume's settings and keeps the Latest resume
 * in step: rendered when it's turned on or the Public profile, Public fields
 * or Visitor theme change, and removed when it's turned off. The old file stays
 * until the new one replaces it in one put, so Visitors always get a PDF and
 * the render time only moves once the new file is in place. If the render
 * fails, the old file goes (it may show what the Owner has just hidden) and
 * Visitors are told it's being prepared until a render works.
 */
export async function changePublicResume(change: PublicResumeChange): Promise<void> {
  const before = await loadSettings();
  const profileBefore = await publicProfileId(before);
  await saveSettings({
    publicResume: change.on,
    publicProfileId: change.profileId,
    publicFields: change.fields,
    visitorThemeId: change.themeId,
    visitorBudgetUsd: change.budgetUsd,
  });
  const after = await loadSettings();
  // Proposed changes belong to the Public profile: another one's aren't the new one's.
  if (profileBefore !== (await publicProfileId(after))) await clearProposals();

  if (!after.publicResume) {
    if (before.publicResume) await removeLatestResume();
    return;
  }
  if (!before.publicResume || profileMadeFrom(before) !== profileMadeFrom(after)) {
    try {
      await onPublicProfileChanged();
    } catch (error) {
      logServerError("Queueing Portfolio webhooks", error);
    }
  }
  if (before.publicResume && madeFrom(before) === madeFrom(after)) return;
  // Nothing to render while the Public profile the Owner chose is gone.
  if (!(await publicProfileId(after))) return removeLatestResume();
  try {
    await renderLatestResume();
  } catch (error) {
    // The old file may show what the Owner has just hidden: better none than that.
    await removeLatestResume();
    throw error;
  }
}
