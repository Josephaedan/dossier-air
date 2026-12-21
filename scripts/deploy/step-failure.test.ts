import { describe, expect, it } from "vitest";

import { stepFailureMessage } from "./step-failure";

describe("stepFailureMessage", () => {
  it("names the step and its exit code when the command exits non-zero", () => {
    expect(stepFailureMessage("Applying migrations", { status: 1, signal: null })).toBe(
      "Applying migrations failed with exit code 1.",
    );
  });

  it("names the step and the error when the command could not start", () => {
    expect(
      stepFailureMessage("Building Next.js", { status: null, signal: null, error: new Error("spawn yarn ENOENT") }),
    ).toBe("Building Next.js could not start: spawn yarn ENOENT.");
  });

  it("names the step and the signal when the command was killed", () => {
    expect(stepFailureMessage("Seeding the built-in themes", { status: null, signal: "SIGKILL" })).toBe(
      "Seeding the built-in themes was stopped by signal SIGKILL.",
    );
  });
});
