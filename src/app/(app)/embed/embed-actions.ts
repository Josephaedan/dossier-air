"use server";

import { action } from "@/lib/action";
import { embedAppearanceSchema } from "@/lib/public-resume/embed-appearance";
import { saveSettings } from "@/lib/settings-data";

// Embed → Appearance (#21): how the widget looks on the Owner's own site. It's
// served inside /api/public/embed.js, so only what the schema allows gets in:
// hex colours, a font from the allow-list and a small radius.

/** Saves the Embed's appearance, the next time embed.js is fetched; the Public resume needs no render for it. */
export const saveEmbedAppearance = action(embedAppearanceSchema, async (appearance, { toast }) => {
  await saveSettings({ embedAppearance: appearance });
  toast("Appearance saved.");
  return appearance;
});
