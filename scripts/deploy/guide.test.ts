import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// The deployment guide and README (issue #14). These checks keep the guide in
// step with the code: every variable src/lib/env.ts reads must be in it.

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

const guide = read("docs/deploying-to-vercel.md");
const readme = read("README.md");
const envSource = read("src/lib/env.ts");

// The keys of the zod schema in src/lib/env.ts: two-space indent, then NAME:.
const envVariables = [...envSource.matchAll(/^  ([A-Z][A-Z0-9_]+):/gm)].map((match) => match[1]);

describe("the deployment guide", () => {
  it("finds the variables the app reads, so the check below is not empty", () => {
    expect(envVariables).toEqual(expect.arrayContaining(["DOSSIER_PASSWORD", "DOSSIER_SECRET", "DATABASE_URL", "CRON_SECRET"]));
  });

  it.each(envVariables)("has a table row for %s", (name) => {
    // A row starts the line: a mention inside a sentence does not document the variable.
    expect(guide).toMatch(new RegExp(`^\\| \`${name}\` \\|`, "m"));
  });

  it("uses Neon's own name for the unpooled string, not a hedge", () => {
    expect(guide).toContain("DATABASE_URL_UNPOOLED");
    expect(guide).not.toContain("as far as we know");
  });

  it("explains the pooled and direct database URLs, and the migration variable DIRECT_URL", () => {
    expect(guide).toContain("DIRECT_URL");
    expect(guide).toMatch(/pooled/i);
    expect(guide).toMatch(/direct/i);
  });

  it("names the Neon and Supabase free tiers", () => {
    expect(guide).toContain("Neon");
    expect(guide).toContain("Supabase");
  });

  it("says how to make the password hash and the secret without running the app", () => {
    expect(guide).toContain("yarn hash-password");
    expect(guide).toContain("randomBytes(32)");
  });

  it("covers the smoke test and the optional GitHub Actions workflow", () => {
    expect(guide).toContain("yarn smoke-test");
    expect(guide).toContain(".github/workflows/schedule.yml");
  });
});

describe("the README", () => {
  it("has a Deploy to Vercel button that clones this repository and offers Neon", () => {
    expect(readme).toContain("https://vercel.com/new/clone?");
    expect(readme).toContain("repository-url=https%3A%2F%2Fgithub.com%2FJosephaedan%2Fdossier-air");
    expect(readme).not.toMatch(/integration-ids/);
  });

  it("asks only for the temporary password, and creates the private Blob store that onboarding saves to", () => {
    const button = new URL(/\((https:\/\/vercel\.com\/new\/clone\?[^)]+)\)/.exec(readme)![1]);
    expect(button.searchParams.get("env")).toBe("SETUP_PASSWORD");
    expect(JSON.parse(button.searchParams.get("stores")!)).toEqual([{ type: "blob", access: "private" }]);
  });

  it("links the guide", () => {
    expect(readme).toContain("docs/deploying-to-vercel.md");
  });

  it("no longer says the guide is still to come", () => {
    expect(readme).not.toMatch(/is coming/);
  });
});

describe("the package manager", () => {
  // Vercel starts Yarn 1, which can't read the lockfile. It hands over to the release at yarnPath, and to nothing else.
  it("is in the repository, as the version and the exact file that package.json pins", () => {
    const release = /^yarnPath: (\S+)$/m.exec(read(".yarnrc.yml"))?.[1];
    expect(release).toBeDefined();
    expect(existsSync(path.join(root, release!))).toBe(true);
    const sha512 = createHash("sha512").update(readFileSync(path.join(root, release!))).digest("hex");
    const { packageManager } = JSON.parse(read("package.json")) as { packageManager: string };
    expect(packageManager).toBe(`yarn@${/yarn-(.+)\.cjs$/.exec(release!)![1]}+sha512.${sha512}`);
  });
});

describe("the Next.js config", () => {
  const config = read("next.config.ts");

  it("doesn't build a standalone server, which Vercel doesn't use", () => {
    expect(config).not.toContain("standalone");
  });

  it("doesn't trace all of playwright-core into every function", () => {
    expect(config).not.toContain("playwright-core/**");
  });

  it("traces the playwright-core file that PDF rendering reads into the functions", () => {
    expect(config).toContain("outputFileTracingIncludes");
    expect(config).toContain("playwright-core/browsers.json");
  });
});
