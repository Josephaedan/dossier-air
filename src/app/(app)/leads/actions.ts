"use server";

import { z } from "zod";

import { action, ActionError } from "@/lib/action";
import { convertLeadToApplication, deleteLead, markLeadsSeen } from "@/lib/leads-data";

// Server Actions for /leads (#20, ADR-0010). Every export uses action() so the
// session is verified on every call (E11-5).

/** Turns a Lead into a Draft Application using the posting already read. */
export const turnLeadIntoApplication = action(
  z.object({ id: z.string().min(1).max(100) }),
  async ({ id }, { toast }) => {
    const result = await convertLeadToApplication(id);
    if (!result.ok) throw new ActionError("That lead no longer exists.");
    toast(result.created ? "Turned into a draft application." : "Opening the application already created from this lead.");
    return { applicationId: result.applicationId, created: result.created };
  },
);

/** Deletes a Lead without deleting any Application it was converted into. */
export const removeLead = action(
  z.object({ id: z.string().min(1).max(100) }),
  async ({ id }, { toast }) => {
    const deleted = await deleteLead(id);
    if (deleted === 0) throw new ActionError("That lead no longer exists.");
    toast("Lead deleted.");
    return { id };
  },
);

/** Marks the rendered unseen Leads as seen so newly arrived Leads stay badged. */
export const markAllLeadsSeen = action(
  z.object({ ids: z.array(z.string().min(1).max(100)).max(500) }),
  async ({ ids }) => {
    const count = await markLeadsSeen(ids);
    return { count };
  },
);
