import "server-only";

import { z } from "zod";

import { isPasswordHash } from "@/lib/auth/password-hash";
import { blobConfigured } from "@/lib/setup/saved-setup";
import { hasRequired, REQUIRED_VARIABLES, withSavedSetup } from "@/lib/setup/values";

const SECRET_MIN_LENGTH = 32;
const GENERATE_SECRET = "for example the output of `openssl rand -base64 32`";
const HASH_PASSWORD = "Make one with `yarn hash-password`";

const AI_PROVIDERS = ["ai-gateway", "openai", "anthropic", "mistral"] as const;
const JOB_SOURCE_NAMES = ["jsearch", "adzuna", "freehire", "off"] as const;
const SCORER_NAMES = ["ai", "jev", "openai-decisions", "openrouter"] as const;

// An empty value (`DOSSIER_AI_KEY=` in .env) counts as unset.
const unsetIfEmpty = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const required = (name: string, fix: string) =>
  z.preprocess(
    unsetIfEmpty,
    z.string({ error: `${name} is not set. ${fix}` }),
  );

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess(unsetIfEmpty, schema.optional());

const schema = z.object({
  // Never echo the value: it may be the password itself, set by mistake.
  DOSSIER_PASSWORD: required(
    "DOSSIER_PASSWORD",
    `Set it to a hash of the password you want to sign in with. ${HASH_PASSWORD}.`,
  ).pipe(
    z.string().trim().refine(isPasswordHash, {
      error: `DOSSIER_PASSWORD must be a hash of your password, not the password itself. ${HASH_PASSWORD} and set DOSSIER_PASSWORD to what it prints.`,
    }),
  ),
  DOSSIER_SECRET: required(
    "DOSSIER_SECRET",
    `Set it to a random string of at least ${SECRET_MIN_LENGTH} characters, ${GENERATE_SECRET}.`,
  ).pipe(
    z.string().min(SECRET_MIN_LENGTH, {
      error: (issue) =>
        `DOSSIER_SECRET is too short (${String(issue.input).length} characters). Use at least ${SECRET_MIN_LENGTH} random characters, ${GENERATE_SECRET}.`,
    }),
  ),
  DATABASE_URL: required(
    "DATABASE_URL",
    "Set it to your PostgreSQL connection string, e.g. postgresql://user:password@host:5432/dossier.",
  ).pipe(
    // Never echo the value: it contains the database password.
    z.string().regex(/^postgres(ql)?:\/\//, {
      error: "DATABASE_URL must be a PostgreSQL connection string starting with postgresql://.",
    }),
  ),
  DOSSIER_BACKUP_RETENTION_DAYS: z
    .preprocess(unsetIfEmpty, z.string().trim().default("14"))
    .pipe(
      z.string().regex(/^\d+$/, {
        error: (issue) =>
          `DOSSIER_BACKUP_RETENTION_DAYS must be a whole number of days (got "${String(issue.input)}").`,
      }),
    )
    .transform(Number)
    .pipe(
      z.number().min(1, {
        error: "DOSSIER_BACKUP_RETENTION_DAYS must be at least 1.",
      }),
    ),
  DOSSIER_AI_PROVIDER: optional(
    z.enum(AI_PROVIDERS, {
      error: (issue) =>
        `DOSSIER_AI_PROVIDER must be one of ${AI_PROVIDERS.join(", ")} (got "${String(issue.input)}").`,
    }),
  ),
  DOSSIER_AI_URL: optional(
    z.url({
      protocol: /^https?$/,
      error: "DOSSIER_AI_URL must be an http:// or https:// URL.",
    }),
  ),
  DOSSIER_AI_MODEL: optional(z.string()),
  // Never echo the value: it's an API key.
  DOSSIER_AI_KEY: optional(z.string()),
  DOSSIER_AI_TIMEOUT_SECONDS: optional(
    z
      .string()
      .trim()
      .regex(/^\d+$/, {
        error: (issue) =>
          `DOSSIER_AI_TIMEOUT_SECONDS must be a whole number of seconds (got "${String(issue.input)}").`,
      })
      .transform(Number)
      .pipe(z.number().min(5, { error: "DOSSIER_AI_TIMEOUT_SECONDS must be at least 5." })),
  ),
  // Defaults for Settings → Job search (E14-4), until a choice is saved there.
  DOSSIER_JOBS_SOURCE: optional(
    z.enum(JOB_SOURCE_NAMES, {
      error: (issue) => `DOSSIER_JOBS_SOURCE must be one of ${JOB_SOURCE_NAMES.join(", ")} (got "${String(issue.input)}").`,
    }),
  ),
  // Never echo the values: they're API keys.
  DOSSIER_JSEARCH_KEY: optional(z.string()),
  DOSSIER_JSEARCH_HOST: optional(
    z.enum(["openwebninja", "rapidapi"], {
      error: (issue) => `DOSSIER_JSEARCH_HOST must be openwebninja or rapidapi (got "${String(issue.input)}").`,
    }),
  ),
  DOSSIER_ADZUNA_APP_ID: optional(z.string()),
  DOSSIER_ADZUNA_KEY: optional(z.string()),
  // FreeHire origin; unset uses https://freehire.me. Point at a self-hosted
  // FreeHire, or leave unset for the public catalogue.
  DOSSIER_FREEHIRE_URL: optional(
    z.url({ protocol: /^https?$/, error: "DOSSIER_FREEHIRE_URL must be an http:// or https:// URL." }).transform((url) => url.replace(/\/+$/, "")),
  ),
  // Defaults for Settings → Scoring (#274, E25-2), until a choice is saved there:
  // ai scores postings with the AI provider, jev with TypeSafe's Jev,
  // openai-decisions and openrouter with those (their keys are saved in Settings).
  DOSSIER_SCORER: optional(
    z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.enum(SCORER_NAMES, { error: (issue) => `DOSSIER_SCORER must be one of ${SCORER_NAMES.join(", ")} (got "${String(issue.input)}").` })),
  ),
  // Never echo the value: it's an API key.
  DOSSIER_TYPESAFE_KEY: optional(z.string().trim()),
  // The shared secret for the schedule endpoints (/api/schedule/*, ADR-0003):
  // Vercel sends it as `Authorization: Bearer <CRON_SECRET>` for its daily
  // schedules, and the optional GitHub Actions workflow sends it too. Unset,
  // every schedule call is refused. Never echo the value.
  CRON_SECRET: optional(
    z.string().trim().min(SECRET_MIN_LENGTH, {
      error: (issue) =>
        `CRON_SECRET is too short (${String(issue.input).length} characters). Use at least ${SECRET_MIN_LENGTH} random characters, ${GENERATE_SECRET}.`,
    }),
  ),
  // The shared secret for the automatic portfolio sync endpoint
  // (POST /api/content-source/sync, #23): a content repository workflow sends it
  // as `Authorization: Bearer <CONTENT_SYNC_SECRET>`. Unset, every call is
  // refused. Never echo the value.
  CONTENT_SYNC_SECRET: optional(
    z.string().trim().min(SECRET_MIN_LENGTH, {
      error: (issue) =>
        `CONTENT_SYNC_SECRET is too short (${String(issue.input).length} characters). Use at least ${SECRET_MIN_LENGTH} random characters, ${GENERATE_SECRET}.`,
    }),
  ),
  // Google sign-in for Gmail and Calendar (E15-1): an OAuth client of type
  // "Web application". Settings → Google can save one instead, which wins.
  // Never echo the secret.
  DOSSIER_GOOGLE_CLIENT_ID: optional(z.string().trim()),
  DOSSIER_GOOGLE_CLIENT_SECRET: optional(z.string().trim()),
  // The address Dossier is reached at, e.g. https://dossier.example.com, for
  // Google's redirect. Defaults to the address of the request that connects.
  DOSSIER_PUBLIC_URL: optional(
    z.url({ protocol: /^https?$/, error: "DOSSIER_PUBLIC_URL must be an http:// or https:// URL." }).transform((url) => url.replace(/\/+$/, "")),
  ),
  // Set by Vercel on every deployment ("1"), and the deployment's own host
  // without a protocol, e.g. dossier-air-abc.vercel.app (PDF rendering, print
  // pages). Not set anywhere else.
  VERCEL: optional(z.string()),
  VERCEL_URL: optional(z.string()),
  // Also set by Vercel (#62): "production", "preview" or "development"; the
  // project's production domain without a protocol (set on previews too); and,
  // when Protection Bypass for Automation is on, the secret that lets a
  // request through Deployment Protection. The Latest resume's render is
  // handed to the deployment's Chromium function through these. Never echo the secret.
  VERCEL_ENV: optional(z.string()),
  VERCEL_PROJECT_PRODUCTION_URL: optional(z.string()),
  VERCEL_AUTOMATION_BYPASS_SECRET: optional(z.string()),
  // For the end-to-end tests only: sends every job source's requests to
  // <url>/<source> instead, where a fake source answers (e2e/fake-jobs.mts).
  DOSSIER_JOBS_TEST_BASE_URL: optional(
    z.url({ protocol: /^https?$/, error: "DOSSIER_JOBS_TEST_BASE_URL must be an http:// or https:// URL." }),
  ),
  // For the end-to-end tests only: sends Google's sign-in, Gmail and Calendar
  // requests to <url>/<host> instead, where a fake Google answers
  // (e2e/fake-google.mts).
  DOSSIER_GOOGLE_TEST_BASE_URL: optional(
    z.url({ protocol: /^https?$/, error: "DOSSIER_GOOGLE_TEST_BASE_URL must be an http:// or https:// URL." }),
  ),
  // Where the project's backend is (portals/catalog.ts), when it isn't
  // the real one: for development against a local copy, and the end-to-end tests.
  DOSSIER_API_URL: optional(
    z.url({ protocol: /^https?$/, error: "DOSSIER_API_URL must be an http:// or https:// URL." }).transform((url) => url.replace(/\/+$/, "")),
  ),
  // For the end-to-end tests only: sends Jev's requests to <url> instead of
  // TypeSafe's API (e2e/fake-jobs.mts answers).
  DOSSIER_TYPESAFE_TEST_BASE_URL: optional(
    z.url({ protocol: /^https?$/, error: "DOSSIER_TYPESAFE_TEST_BASE_URL must be an http:// or https:// URL." }),
  ),
  // For the end-to-end tests only: sends GitHub Content source requests to
  // <url> instead of https://api.github.com.
  DOSSIER_GITHUB_TEST_BASE_URL: optional(
    z.url({ protocol: /^https?$/, error: "DOSSIER_GITHUB_TEST_BASE_URL must be an http:// or https:// URL." }).transform((url) => url.replace(/\/+$/, "")),
  ),
});

export type Env = z.infer<typeof schema>;

/** Thrown when the environment is invalid; `problems` has one message per variable. */
export class EnvError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid environment:\n${problems.join("\n")}`);
    this.name = "EnvError";
  }
}

/** Validates the environment. Messages name the variable and how to fix it, never its value. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  return parsed(schema, source);
}

function parsed<T>(shape: z.ZodType<T>, source: Record<string, string | undefined>): T {
  const result = shape.safeParse(source);
  if (!result.success) {
    throw new EnvError(result.error.issues.map((issue) => issue.message));
  }
  return result.data;
}

// The variables that have a default or may be left out: readable before onboarding (/setup) is done.
const optionalSchema = schema.omit({ DOSSIER_PASSWORD: true, DOSSIER_SECRET: true, DATABASE_URL: true });
type OptionalEnv = z.infer<typeof optionalSchema>;

let cached: Env | undefined;
let cachedOptional: OptionalEnv | undefined;

/** Everything, with what onboarding saved (loadSavedSetup() in setup/state.ts) where a variable isn't set. */
function load(): Env {
  cached ??= parseEnv(withSavedSetup(process.env));
  return cached;
}

function loadOptional(): OptionalEnv {
  cachedOptional ??= parsed(optionalSchema, process.env);
  return cachedOptional;
}

const isRequired = (key: PropertyKey) => (REQUIRED_VARIABLES as readonly PropertyKey[]).includes(key);

/**
 * The validated environment. It's parsed on first use rather than on import,
 * so `next build` works without the secrets; `checkEnvOnStartup()` makes sure
 * a running server has them.
 */
export const env: Readonly<Env> = new Proxy({} as Env, {
  get: (_, key) => (isRequired(key) ? load()[key as keyof Env] : loadOptional()[key as keyof OptionalEnv]),
});

/**
 * Called once from `register()` in instrumentation.ts: stops the server if the
 * environment is invalid. A deployment that can still be set up at /setup, or
 * can say there what it's missing, starts without the required variables.
 */
export function checkEnvOnStartup(): void {
  try {
    if (!hasRequired() && (blobConfigured() || process.env.VERCEL)) loadOptional();
    else load();
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    for (const problem of error.problems) {
      console.error(`Dossier Air can't start: ${problem}`);
    }
    process.exit(1);
  }
}
