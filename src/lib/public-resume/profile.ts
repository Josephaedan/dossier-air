import "server-only";

import { prisma } from "@/lib/prisma";
import { firstProfileId } from "@/lib/profiles";
import type { SettingsData } from "@/lib/settings";

/**
 * The Public profile's id: the one the Owner chose, or the first profile when
 * they chose none. Null when the one they chose has been deleted: Visitors are
 * never handed a different profile than the one the Owner picked, so the Public
 * resume gives nothing until they choose another.
 */
export async function publicProfileId(settings: Pick<SettingsData, "publicProfileId">): Promise<string | null> {
  if (settings.publicProfileId === null) return firstProfileId();
  const found = await prisma.profile.findUnique({ where: { id: settings.publicProfileId }, select: { id: true } });
  return found?.id ?? null;
}
