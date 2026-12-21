// What `vercel-build` does, decided from the environment Vercel sets for the
// build (VERCEL_ENV). Only a production build touches the database: it applies
// the migrations and seeds the built-in themes, so a deploy is never live with
// an old schema (issue #14). Previews and local builds only generate
// the Prisma Client and build Next.js.

export type BuildStep = {
  label: string;
  command: string[];
};

export function buildPlan(env: Record<string, string | undefined>): BuildStep[] {
  const generate: BuildStep = { label: "Generating the Prisma Client", command: ["prisma", "generate"] };
  const build: BuildStep = { label: "Building Next.js", command: ["next", "build"] };

  if (env.VERCEL_ENV !== "production") return [generate, build];

  if (!env.DATABASE_URL) {
    throw new Error(
      "The production build needs DATABASE_URL to apply the migrations. Set it in the Vercel project's environment variables (see docs/deploying-to-vercel.md).",
    );
  }

  return [
    generate,
    { label: "Applying migrations", command: ["prisma", "migrate", "deploy"] },
    { label: "Seeding the built-in themes", command: ["prisma", "db", "seed"] },
    build,
  ];
}
