import { describe, expect, it } from "vitest";

import { E2E_RECORD_HOLD_MS, E2E_RECORD_SLOW_MO_MS, e2eRecordingHoldMs, e2eRecordingUse } from "./e2e-recording";

describe("e2eRecordingUse", () => {
  it("leaves the normal run's options alone when E2E_RECORD isn't set", () => {
    expect(e2eRecordingUse({})).toEqual({});
  });

  it("leaves them alone when E2E_RECORD is empty", () => {
    expect(e2eRecordingUse({ E2E_RECORD: "" })).toEqual({});
  });

  it("paces every action and records a video of every spec when E2E_RECORD is 1", () => {
    expect(e2eRecordingUse({ E2E_RECORD: "1" })).toEqual({
      launchOptions: { slowMo: E2E_RECORD_SLOW_MO_MS },
      video: "on",
    });
  });

  it("paces each action by half a second", () => {
    expect(E2E_RECORD_SLOW_MO_MS).toBe(500);
  });
});

describe("e2eRecordingHoldMs", () => {
  it("holds nothing when E2E_RECORD isn't set, so the normal run is unchanged", () => {
    expect(e2eRecordingHoldMs({})).toBe(0);
  });

  it("holds nothing when E2E_RECORD is empty", () => {
    expect(e2eRecordingHoldMs({ E2E_RECORD: "" })).toBe(0);
  });

  it("holds the screen after each step when E2E_RECORD is 1", () => {
    expect(e2eRecordingHoldMs({ E2E_RECORD: "1" })).toBe(E2E_RECORD_HOLD_MS);
  });

  it("holds for 300 ms after each step, a short pause that keeps the recording about twice as long", () => {
    expect(E2E_RECORD_HOLD_MS).toBe(300);
  });
});
