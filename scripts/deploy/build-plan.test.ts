import { describe, expect, it } from "vitest";

import { buildPlan } from "./build-plan";

const generate = ["prisma", "generate"];
const migrate = ["prisma", "migrate", "deploy"];
const seed = ["prisma", "db", "seed"];
const build = ["next", "build"];

describe("buildPlan", () => {
  it("runs the production steps in order on a production deployment", () => {
    const plan = buildPlan({ VERCEL_ENV: "production", DATABASE_URL: "postgresql://db" });
    expect(plan.map((step) => step.command)).toEqual([generate, migrate, seed, build]);
  });

  it("never touches the database on a preview deployment", () => {
    const plan = buildPlan({ VERCEL_ENV: "preview" });
    expect(plan.map((step) => step.command)).toEqual([generate, build]);
  });

  it("never touches the database outside Vercel, so a local build needs no database", () => {
    expect(buildPlan({}).map((step) => step.command)).toEqual([generate, build]);
    expect(buildPlan({ VERCEL_ENV: "development" }).map((step) => step.command)).toEqual([generate, build]);
  });

  it("builds without touching a database when there's none yet, since onboarding creates the tables", () => {
    expect(buildPlan({ VERCEL_ENV: "production" }).map((step) => step.command)).toEqual([generate, build]);
  });

  it("marks only the migrations and the seed as needing the database's address", () => {
    const plan = buildPlan({ VERCEL_ENV: "production", DATABASE_URL: "postgresql://db" });
    expect(plan.filter((step) => step.database).map((step) => step.command)).toEqual([migrate, seed]);
  });

  it("labels each step so the build log says what it is doing", () => {
    const labels = buildPlan({ VERCEL_ENV: "production", DATABASE_URL: "postgresql://db" }).map((step) => step.label);
    expect(labels).toEqual([
      "Generating the Prisma Client",
      "Applying migrations",
      "Seeding the built-in themes",
      "Building Next.js",
    ]);
  });
});
