import { describe, expect, it } from "vitest";

import { EnvError, parseEnv } from "./env";

// A hash of "correct horse" (scripts/hash-password.ts).
const PASSWORD_HASH = "argon2id:m=19456,t=2,p=1:CLZW5wQoCjh3Q9CHBp_JWw:Ak2xS7TYlYYrhemlgBkVxFmWXfcMq_rjd0mJGZcZFfA";

const valid = {
  DOSSIER_PASSWORD: PASSWORD_HASH,
  DOSSIER_SECRET: "a".repeat(32),
  DATABASE_URL: "postgresql://postgres:postgres@db:5432/dossier",
};

function problems(source: Record<string, string | undefined>): string[] {
  try {
    parseEnv(source);
  } catch (error) {
    if (error instanceof EnvError) return error.problems;
    throw error;
  }
  throw new Error("Expected parseEnv to throw");
}

describe("parseEnv", () => {
  it("reads the VERCEL variables Vercel sets, and leaves them out when they're not set", () => {
    expect(parseEnv(valid).VERCEL).toBeUndefined();
    expect(parseEnv({ ...valid, VERCEL: "1", VERCEL_URL: "dossier-air-abc.vercel.app" })).toMatchObject({
      VERCEL: "1",
      VERCEL_URL: "dossier-air-abc.vercel.app",
    });
  });

  it("reads DOSSIER_API_URL without its trailing slash, and only an http or https address", () => {
    expect(parseEnv(valid).DOSSIER_API_URL).toBeUndefined();
    expect(parseEnv({ ...valid, DOSSIER_API_URL: "http://api.localhost:3000/v1/" }).DOSSIER_API_URL).toBe("http://api.localhost:3000/v1");
    expect(problems({ ...valid, DOSSIER_API_URL: "ftp://example.com" })).toEqual(["DOSSIER_API_URL must be an http:// or https:// URL."]);
  });

  it("accepts the required variables and fills in defaults", () => {
    expect(parseEnv(valid)).toEqual({
      ...valid,
      DOSSIER_BACKUP_RETENTION_DAYS: 14,
    });
  });

  it("reads the optional variables", () => {
    const env = parseEnv({
      ...valid,
      DOSSIER_BACKUP_RETENTION_DAYS: "30",
      DOSSIER_AI_PROVIDER: "ai-gateway",
      DOSSIER_AI_URL: "https://ai-gateway.vercel.sh/v1",
      DOSSIER_AI_MODEL: "openai/gpt-5-mini",
      DOSSIER_AI_KEY: "sk-test",
    });
    expect(env).toMatchObject({
      DOSSIER_BACKUP_RETENTION_DAYS: 30,
      DOSSIER_AI_PROVIDER: "ai-gateway",
      DOSSIER_AI_URL: "https://ai-gateway.vercel.sh/v1",
      DOSSIER_AI_MODEL: "openai/gpt-5-mini",
      DOSSIER_AI_KEY: "sk-test",
    });
  });

  it("reads the AI timeout in seconds", () => {
    expect(parseEnv({ ...valid, DOSSIER_AI_TIMEOUT_SECONDS: " 300 " }).DOSSIER_AI_TIMEOUT_SECONDS).toBe(300);
    expect(() => parseEnv({ ...valid, DOSSIER_AI_TIMEOUT_SECONDS: "5m" })).toThrow(/whole number of seconds/);
    expect(() => parseEnv({ ...valid, DOSSIER_AI_TIMEOUT_SECONDS: "1" })).toThrow(/at least 5/);
  });

  it("reads CRON_SECRET for the schedule endpoints, which need at least 32 characters when it's set", () => {
    expect(parseEnv(valid).CRON_SECRET).toBeUndefined();
    expect(parseEnv({ ...valid, CRON_SECRET: "c".repeat(32) }).CRON_SECRET).toBe("c".repeat(32));
    expect(parseEnv({ ...valid, CRON_SECRET: "" }).CRON_SECRET).toBeUndefined();
    expect(problems({ ...valid, CRON_SECRET: "short" })).toEqual([expect.stringMatching(/^CRON_SECRET is too short \(5 characters\)/)]);
  });

  it("reads CONTENT_SYNC_SECRET for the automatic portfolio sync endpoint, trimmed and min 32 chars, never echoed (#23)", () => {
    expect(parseEnv(valid).CONTENT_SYNC_SECRET).toBeUndefined();
    expect(parseEnv({ ...valid, CONTENT_SYNC_SECRET: ` ${"c".repeat(32)} ` }).CONTENT_SYNC_SECRET).toBe("c".repeat(32));
    expect(parseEnv({ ...valid, CONTENT_SYNC_SECRET: "" }).CONTENT_SYNC_SECRET).toBeUndefined();
    const msgs = problems({ ...valid, CONTENT_SYNC_SECRET: "too-short-secret" });
    expect(msgs).toEqual([expect.stringMatching(/^CONTENT_SYNC_SECRET is too short \(16 characters\)/)]);
    expect(msgs.join("\n")).not.toContain("too-short-secret");
  });

  it("treats empty values as unset", () => {
    const env = parseEnv({ ...valid, DOSSIER_AI_KEY: "" });
    expect(env.DOSSIER_AI_KEY).toBeUndefined();
    expect(problems({ ...valid, DOSSIER_PASSWORD: "" })).toEqual([
      expect.stringMatching(/^DOSSIER_PASSWORD is not set\./),
    ]);
  });

  it("names every missing required variable", () => {
    expect(problems({})).toEqual([
      expect.stringMatching(/^DOSSIER_PASSWORD is not set\. Set it to/),
      expect.stringMatching(/^DOSSIER_SECRET is not set\. .*openssl rand/),
      expect.stringMatching(/^DATABASE_URL is not set\. /),
    ]);
  });

  it("takes only a PostgreSQL connection string as the database (A2: no SQLite file)", () => {
    expect(parseEnv(valid).DATABASE_URL).toBe("postgresql://postgres:postgres@db:5432/dossier");
    expect(problems({ ...valid, DATABASE_URL: "file:/data/dossier.db" })).toEqual([
      "DATABASE_URL must be a PostgreSQL connection string starting with postgresql://.",
    ]);
  });

  it("wants a hash of the password, not the password itself", () => {
    expect(problems({ ...valid, DOSSIER_PASSWORD: "correct horse" })).toEqual([
      expect.stringMatching(/^DOSSIER_PASSWORD must be a hash of your password, not the password itself\. .*hash-password/),
    ]);
    expect(parseEnv({ ...valid, DOSSIER_PASSWORD: ` ${PASSWORD_HASH}\n` }).DOSSIER_PASSWORD).toBe(PASSWORD_HASH);
  });

  it("rejects a secret shorter than 32 characters", () => {
    expect(problems({ ...valid, DOSSIER_SECRET: "short" })).toEqual([
      expect.stringMatching(/^DOSSIER_SECRET is too short \(5 characters\)\./),
    ]);
  });

  it("never echoes secret values", () => {
    const messages = problems({
      DOSSIER_PASSWORD: "hunter2",
      DOSSIER_SECRET: "tiny-secret",
      DATABASE_URL: "mysql://root:db-password@db/dossier",
    }).join("\n");
    expect(messages).not.toContain("hunter2");
    expect(messages).not.toContain("tiny-secret");
    expect(messages).not.toContain("db-password");
    expect(messages).toMatch(/DATABASE_URL must be a PostgreSQL connection string/);
  });

  it("rejects invalid optional values", () => {
    expect(
      problems({
        ...valid,
        DOSSIER_BACKUP_RETENTION_DAYS: "two weeks",
        DOSSIER_AI_PROVIDER: "gemini",
        DOSSIER_AI_URL: "ftp://example.com",
      }),
    ).toEqual([
      'DOSSIER_BACKUP_RETENTION_DAYS must be a whole number of days (got "two weeks").',
      'DOSSIER_AI_PROVIDER must be one of ai-gateway, openai, anthropic, mistral (got "gemini").',
      "DOSSIER_AI_URL must be an http:// or https:// URL.",
    ]);
    expect(problems({ ...valid, DOSSIER_BACKUP_RETENTION_DAYS: "0" })).toEqual([
      "DOSSIER_BACKUP_RETENTION_DAYS must be at least 1.",
    ]);
  });
});

describe("job search variables (E14-4)", () => {
  it("reads the source and its keys", () => {
    expect(
      parseEnv({
        ...valid,
        DOSSIER_JOBS_SOURCE: "jsearch",
        DOSSIER_JSEARCH_KEY: "ak_test",
        DOSSIER_JSEARCH_HOST: "rapidapi",
        DOSSIER_ADZUNA_APP_ID: "app",
        DOSSIER_ADZUNA_KEY: "adz",
        DOSSIER_FREEHIRE_URL: "https://jobs.example/",
      }),
    ).toMatchObject({
      DOSSIER_JOBS_SOURCE: "jsearch",
      DOSSIER_JSEARCH_KEY: "ak_test",
      DOSSIER_JSEARCH_HOST: "rapidapi",
      DOSSIER_ADZUNA_APP_ID: "app",
      DOSSIER_ADZUNA_KEY: "adz",
      DOSSIER_FREEHIRE_URL: "https://jobs.example",
    });
    expect(parseEnv({ ...valid, DOSSIER_JOBS_SOURCE: "freehire" }).DOSSIER_JOBS_SOURCE).toBe("freehire");
  });

  it("no longer offers the Bundesagentur für Arbeit as a source", () => {
    expect(problems({ ...valid, DOSSIER_JOBS_SOURCE: "arbeitsagentur" })).toEqual([
      'DOSSIER_JOBS_SOURCE must be one of jsearch, adzuna, freehire, off (got "arbeitsagentur").',
    ]);
  });

  it("rejects sources and hosts it doesn't know, without echoing keys", () => {
    expect(problems({ ...valid, DOSSIER_JOBS_SOURCE: "linkedin", DOSSIER_JSEARCH_HOST: "google", DOSSIER_JSEARCH_KEY: "ak_secret" })).toEqual([
      'DOSSIER_JOBS_SOURCE must be one of jsearch, adzuna, freehire, off (got "linkedin").',
      'DOSSIER_JSEARCH_HOST must be openwebninja or rapidapi (got "google").',
    ]);
  });
});
