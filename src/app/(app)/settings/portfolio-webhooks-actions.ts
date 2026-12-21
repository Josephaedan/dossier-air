"use server";

import { z } from "zod";

import { action, ActionError } from "@/lib/action";
import { prisma } from "@/lib/prisma";
import {
  addPortfolioWebhook,
  INVALID_WEBHOOK_URL_MESSAGE,
  MAX_PORTFOLIO_WEBHOOKS,
  MAX_WEBHOOK_URL_LENGTH,
  normalizeWebhookUrl,
  removePortfolioWebhook,
} from "@/lib/public-resume/webhooks";

/** Adds a "profile changed" webhook URL and returns its generated signing secret once (#28). */
export const createPortfolioWebhook = action(
  z.object({
    url: z.string().trim().min(1, "Enter a webhook URL first.").max(MAX_WEBHOOK_URL_LENGTH),
  }),
  async ({ url }, { toast }) => {
    const normalized = normalizeWebhookUrl(url);
    if (!normalized) {
      throw new ActionError(INVALID_WEBHOOK_URL_MESSAGE);
    }
    const existing = await prisma.portfolioWebhook.findUnique({
      where: { url: normalized },
      select: { id: true },
    });
    if (existing) {
      throw new ActionError("That webhook URL is already added.");
    }
    const count = await prisma.portfolioWebhook.count();
    if (count >= MAX_PORTFOLIO_WEBHOOKS) {
      throw new ActionError(`That's ${MAX_PORTFOLIO_WEBHOOKS} webhooks already. Remove one first.`);
    }
    const created = await addPortfolioWebhook(normalized);
    toast("Webhook added.");
    return created;
  },
);

/** Removes a "profile changed" webhook URL (#28). */
export const deletePortfolioWebhook = action(
  z.object({ id: z.string().min(1).max(100) }),
  async ({ id }, { toast }) => {
    await removePortfolioWebhook(id);
    toast("Webhook removed.");
    return { id };
  },
);
