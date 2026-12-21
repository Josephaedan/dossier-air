import "server-only";

import type { PrismaClient } from "@/generated/prisma/client";
import { logServerError } from "@/lib/log";

// The Latest resume has to follow edits to the Public profile (#15). Edits
// come from dozens of actions, imports and jobs, so they're noticed once, here,
// at the database client every one of them writes through (src/lib/prisma.ts),
// rather than in each. Any write to what a resume is made from counts, whichever
// profile it's in: a burst of them folds into one render (queue.ts).

/** The models a resume is made from: the basics, the profiles and their entries, and the themes. */
const RESUME_MODELS = new Set([
  "Profile",
  "ProfileField",
  "Skill",
  "Language",
  "Experience",
  "ExperienceSkill",
  "Project",
  "ProjectSkill",
  "Education",
  "Certification",
  "Publication",
  "Reference",
  "CustomSection",
  "CustomItem",
  "Theme",
]);

const WRITES = /^(create|update|upsert|delete)/;

/**
 * The client, telling queue.ts's `onProfileWrite` after every write to a model
 * a resume is made from. It never makes the write fail, and runs after it, so
 * the queue sees the new data.
 */
export function watchProfileWrites(client: PrismaClient): PrismaClient {
  const watched = client.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const result = await query(args);
          if (RESUME_MODELS.has(model) && WRITES.test(operation)) {
            try {
              // Loaded when needed: the queue itself uses this client.
              await (await import("./queue")).onProfileWrite();
            } catch (error) {
              logServerError("Queueing the Latest resume", error);
            }
          }
          return result;
        },
      },
    },
  });
  return watched as unknown as PrismaClient;
}
