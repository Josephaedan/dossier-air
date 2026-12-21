import { describe, expect, it } from "vitest";

import { E2E_RECORD_HOLD_MS, E2E_RECORD_SLOW_MO_MS, e2eRecordingSettings, playwrightArgs } from "./e2e-recording";

describe("e2eRecordingSettings", () => {
  it("is off when E2E_RECORD isn't set: no pacing, no video, no hold", () => {
    expect(e2eRecordingSettings({})).toEqual({ holdMs: 0, use: {} });
  });

  it("is off when E2E_RECORD is empty", () => {
    expect(e2eRecordingSettings({ E2E_RECORD: "" })).toEqual({ holdMs: 0, use: {} });
  });

  it("paces each action, records every spec on video and holds after each step when E2E_RECORD is 1", () => {
    expect(e2eRecordingSettings({ E2E_RECORD: "1" })).toEqual({
      holdMs: E2E_RECORD_HOLD_MS,
      use: { launchOptions: { slowMo: E2E_RECORD_SLOW_MO_MS }, video: "on" },
    });
  });

  it("paces each action by half a second", () => {
    expect(E2E_RECORD_SLOW_MO_MS).toBe(500);
  });

  it("holds 300 ms after each step", () => {
    expect(E2E_RECORD_HOLD_MS).toBe(300);
  });
});

describe("playwrightArgs", () => {
  it("passes the spec and options through unchanged", () => {
    expect(playwrightArgs(["e2e/agent.spec.ts", "-g", "finds"])).toEqual(["e2e/agent.spec.ts", "-g", "finds"]);
  });

  it("drops the leading -- that yarn may pass through", () => {
    expect(playwrightArgs(["--", "e2e/agent.spec.ts"])).toEqual(["e2e/agent.spec.ts"]);
  });

  it("keeps a -- that comes after the spec", () => {
    expect(playwrightArgs(["e2e/agent.spec.ts", "--", "x"])).toEqual(["e2e/agent.spec.ts", "--", "x"]);
  });

  it("passes no timeout of its own, so Playwright's per-test timeout applies", () => {
    expect(playwrightArgs(["e2e/agent.spec.ts"]).some((arg) => arg.startsWith("--timeout"))).toBe(false);
  });
});
