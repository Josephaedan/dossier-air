"use server";

import { z } from "zod";

import { action, ActionError } from "@/lib/action";
import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { loadVisitorBudgetStatus } from "@/lib/public-resume/budget-data";
import { publicFieldsSchema } from "@/lib/public-resume/fields";
import { renderLatestResume } from "@/lib/public-resume/latest";
import { publicProfileId } from "@/lib/public-resume/profile";
import { MAX_PUBLIC_ORIGINS, normalizeOrigin } from "@/lib/public-resume/origins";
import { changePublicResume } from "@/lib/public-resume/settings";
import { loadSettings, saveSettings } from "@/lib/settings-data";
import { loadTheme } from "@/lib/theme-data";

// Settings → Public resume (#15): whether Visitors can get the Latest resume,
// from which profile, showing which contact details, in which theme, from
// which sites, and the monthly Visitor budget.

/** What the section shows after a change. */
async function view() {
  const settings = await loadSettings();
  const { spentUsd, resetsAt } = await loadVisitorBudgetStatus(settings.visitorBudgetUsd);
  return { on: settings.publicResume, budgetUsd: settings.visitorBudgetUsd, renderedAt: settings.latestResumeRenderedAt, spend: { spentUsd, resetsAt } };
}

/** Runs a render, turning a failure into a message for the Owner; what went wrong is logged. */
async function rendering(work: Promise<unknown>, message: string): Promise<void> {
  try {
    await work;
  } catch (error) {
    logServerError("Rendering the Latest resume", error);
    throw new ActionError(message);
  }
}

const COULDNT_RENDER = "Saved, but the Latest resume couldn't render. Press Render again to try again.";

/** Saves a change to the Public resume's settings; the Latest resume is rendered again when what it's made from changes. */
export const savePublicResume = action(
  z.object({
    on: z.boolean().optional(),
    profileId: z.string().max(100).nullable().optional(),
    fields: publicFieldsSchema.optional(),
    themeId: z.string().min(1).max(100).optional(),
    budgetUsd: z.number().min(0).max(1000).optional(),
  }),
  async (change) => {
    if (change.profileId && !(await prisma.profile.findUnique({ where: { id: change.profileId }, select: { id: true } }))) throw new ActionError("That profile no longer exists.");
    if (change.themeId && !(await loadTheme(change.themeId))) throw new ActionError("That theme no longer exists.");
    await rendering(changePublicResume({ ...change, budgetUsd: change.budgetUsd === undefined ? undefined : Math.round(change.budgetUsd * 100) / 100 }), COULDNT_RENDER);
    return view();
  },
);

/** "Render again": makes the Latest resume afresh, for the Owner who wants to see it or whose last render failed. */
export const renderLatestResumeNow = action(z.object({}), async (_input, { toast }) => {
  const settings = await loadSettings();
  if (!settings.publicResume) throw new ActionError("Turn the Public resume on first.");
  if (!(await publicProfileId(settings))) throw new ActionError("Choose a Public profile first.");
  await rendering(renderLatestResume(), "The Latest resume couldn't render. Try again in a moment.");
  toast("The Latest resume is rendered again.");
  return view();
});

/** Allows a site to call the public addresses from a browser. */
export const addPublicOrigin = action(z.object({ origin: z.string().trim().min(1, "Type your site's address first.").max(500) }), async ({ origin }) => {
  const site = normalizeOrigin(origin);
  if (!site) throw new ActionError("Use a site's address, such as https://me.example (https:// or http://, no wildcards).");
  const { publicOrigins } = await loadSettings();
  if (publicOrigins.includes(site)) return { origins: publicOrigins };
  if (publicOrigins.length >= MAX_PUBLIC_ORIGINS) throw new ActionError(`That's ${MAX_PUBLIC_ORIGINS} sites already. Remove one first.`);
  const origins = [...publicOrigins, site];
  await saveSettings({ publicOrigins: origins });
  return { origins };
});

/** Takes a site off the list: its pages can't call the public addresses any more. */
export const removePublicOrigin = action(z.object({ origin: z.string().max(500) }), async ({ origin }) => {
  const origins = (await loadSettings()).publicOrigins.filter((site) => site !== origin);
  await saveSettings({ publicOrigins: origins });
  return { origins };
});
