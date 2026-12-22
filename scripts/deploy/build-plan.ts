// What `vercel-build` does, decided from the environment Vercel sets for the
// build (VERCEL_ENV). Only a production build touches the database: it applies
// the migrations and seeds the built-in themes, so a deploy is never live with
// an old schema (issue #14). Previews and local builds only generate
// the Prisma Client and build Next.js, and so does the first production build
// of a deployment whose database is chosen afterwards, at /setup.

export type BuildStep = {
  label: string;
  command: string[];
  /** Set for the steps that change the database, the only ones given its address. */
  database?: true;
};

export function buildPlan(env: Record<string, string | undefined>): BuildStep[] {
  const generate: BuildStep = { label: "Generating the Prisma Client", command: ["prisma", "generate"] };
  const build: BuildStep = { label: "Building Next.js", command: ["next", "build"] };

  if (env.VERCEL_ENV !== "production") return [generate, build];

  // Onboarding creates the tables; until then the app only serves /setup.
  if (!env.DATABASE_URL) return [generate, build];

  return [
    generate,
    { label: "Applying migrations", command: ["prisma", "migrate", "deploy"], database: true },
    { label: "Seeding the built-in themes", command: ["prisma", "db", "seed"], database: true },
    build,
  ];
}
