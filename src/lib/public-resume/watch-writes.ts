import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import type { PrismaClient } from "@/generated/prisma/client";
import type { ProposalWrite } from "@/lib/content-source/proposal-hook";
import { PROPOSAL_MODELS } from "@/lib/content-source/proposal-models";
import { proposalsSuppressed } from "@/lib/content-source/suppress";
import { logServerError } from "@/lib/log";

// The Latest resume has to follow edits to the Public profile (#15). Edits
// come from dozens of actions, imports and jobs, so they're noticed once, here,
// at the database client every one of them writes through (src/lib/prisma.ts),
// rather than in each. Any write to what a resume is made from counts, whichever
// profile it's in: a burst of them folds into one render (queue.ts).

/** Models scoped directly to a single profile via `profileId`. */
const PROFILE_SCOPED_MODELS = new Set([
  "Skill",
  "Language",
  "Experience",
  "Project",
  "Education",
  "Certification",
  "Publication",
  "CustomSection",
]);

/** The models Public profile content (and the Content API) are made from: excludes Reference and Theme. */
const PROFILE_CONTENT_MODELS = new Set([
  "Profile",
  "ProfileField",
  ...PROFILE_SCOPED_MODELS,
  "ExperienceSkill",
  "ProjectSkill",
  "CustomItem",
]);

/** The models a resume is made from: the basics, the profiles and their entries, references, and themes. */
const RESUME_MODELS = new Set([...PROFILE_CONTENT_MODELS, "Reference", "Theme"]);

const WRITES = /^(create|update|upsert|delete)/;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function stringField(value: unknown, key: string): string | undefined {
  const field = asRecord(value)?.[key];
  return typeof field === "string" && field.length > 0 ? field : undefined;
}

function uniformProfileId(data: unknown): string | undefined {
  const direct = stringField(data, "profileId");
  if (direct) return direct;
  if (!Array.isArray(data) || data.length === 0) return undefined;
  const first = stringField(data[0], "profileId");
  if (!first) return undefined;
  return data.every((item) => stringField(item, "profileId") === first) ? first : undefined;
}

function writtenProfileId(model: string, args: unknown, result: unknown): string | undefined {
  const input = asRecord(args);
  if (model === "Profile") {
    return stringField(result, "id") ?? stringField(input?.where, "id");
  }
  if (!PROFILE_SCOPED_MODELS.has(model)) return undefined;
  return stringField(result, "profileId") ?? stringField(input?.where, "profileId") ?? uniformProfileId(input?.data);
}

/** What a write, or every write of one transaction, has to be followed up with. */
type Written = { resume: boolean; proposals: ProposalWrite[]; /** The profiles whose public content changed; undefined for a write that doesn't say which. */ profiles: Set<string | undefined> };

const nothing = (): Written => ({ resume: false, proposals: [], profiles: new Set() });

/** The transaction the code running now is in, if any. */
const transaction = new AsyncLocalStorage<Written>();

/** Tells each hook once. It never throws: the writes are already made. */
async function followUp({ resume, proposals, profiles }: Written): Promise<void> {
  // The hooks are loaded when needed: the queues themselves use this client.
  if (resume) {
    try {
      await (await import("./queue")).onProfileWrite();
    } catch (error) {
      logServerError("Queueing the Latest resume", error);
    }
  }
  if (proposals.length > 0) {
    try {
      await (await import("@/lib/content-source/proposal-hook")).onProposalWrites(proposals);
    } catch (error) {
      logServerError("Noting Proposed changes", error);
    }
  }
  for (const profileId of profiles) {
    try {
      await (await import("./webhook-job")).onPublicProfileChanged(profileId);
    } catch (error) {
      logServerError("Queueing Portfolio webhooks", error);
    }
  }
}

/**
 * The client, telling queue.ts's `onProfileWrite` after every write to a model
 * a resume is made from, and webhook-job.ts's `onPublicProfileChanged` after
 * every write to Public profile content (excluding Reference and Theme). It
 * never makes the write fail, and runs after it, so queued jobs see the new data.
 *
 * A transaction's writes are followed up together once it commits (#84): the
 * hooks run queries of their own, which would use up its time after every
 * write, and what they queue must not read the data from before it.
 */
export function watchProfileWrites(client: PrismaClient): PrismaClient {
  const watched = client.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const result = await query(args);
          if (!RESUME_MODELS.has(model) || !WRITES.test(operation)) return result;
          const open = transaction.getStore();
          const written = open ?? nothing();
          const profileId = writtenProfileId(model, args, result);
          written.resume = true;
          if (PROPOSAL_MODELS.has(model) && !proposalsSuppressed()) written.proposals.push({ model, operation, args, result, profileId, at: Date.now() });
          if (PROFILE_CONTENT_MODELS.has(model)) written.profiles.add(profileId);
          if (!open) await followUp(written);
          return result;
        },
      },
    },
  });
  const inTransaction = async (...args: unknown[]) => {
    const written = nothing();
    const result = await transaction.run(written, () => (watched.$transaction as (...args: unknown[]) => Promise<unknown>)(...args));
    await transaction.exit(() => followUp(written));
    return result;
  };
  return new Proxy(watched as unknown as PrismaClient, {
    get: (target, key) => (key === "$transaction" ? inTransaction : Reflect.get(target, key, target)),
  });
}
