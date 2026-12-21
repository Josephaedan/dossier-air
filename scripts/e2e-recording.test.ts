import { describe, expect, it } from "vitest";

import { E2E_RECORD_SLOW_MO_MS, e2eRecordingUse } from "./e2e-recording";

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

  it("paces by a few hundred milliseconds", () => {
    expect(E2E_RECORD_SLOW_MO_MS).toBeGreaterThanOrEqual(200);
    expect(E2E_RECORD_SLOW_MO_MS).toBeLessThanOrEqual(1000);
  });
});
