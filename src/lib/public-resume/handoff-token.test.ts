import { describe, expect, it, vi } from "vitest";

import { signPrintToken, verifyPrintToken } from "@/lib/pdf/print-token";

import { RENDER_HANDOFF_LIFETIME_SECONDS, signRenderHandoffToken, verifyRenderHandoffToken } from "./handoff-token";

vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "a".repeat(32) } }));

describe("render handoff tokens (#62)", () => {
  it("open the one job they were made for", async () => {
    const token = signRenderHandoffToken("job-1");
    expect(verifyRenderHandoffToken(token, "job-1")).toBe(true);
    expect(verifyRenderHandoffToken(token, "job-2")).toBe(false);
  });

  it("expire after a minute", async () => {
    const token = signRenderHandoffToken("job-1");
    const later = new Date(Date.now() + (RENDER_HANDOFF_LIFETIME_SECONDS + 1) * 1000);
    expect(verifyRenderHandoffToken(token, "job-1", { now: later })).toBe(false);
  });

  it("need the server's secret", async () => {
    const forged = signRenderHandoffToken("job-1", { secret: "b".repeat(32) });
    expect(verifyRenderHandoffToken(forged, "job-1")).toBe(false);
  });

  it("refuse anything that isn't one, and a changed expiry", async () => {
    for (const bad of [null, undefined, "", "garbage", "1.2.3", "x.y"]) expect(verifyRenderHandoffToken(bad, "job-1")).toBe(false);
    const [exp, signature] = signRenderHandoffToken("job-1").split(".");
    expect(verifyRenderHandoffToken(`${Number(exp) + 1000}.${signature}`, "job-1")).toBe(false);
  });

  it("aren't print tokens, and print tokens aren't theirs", async () => {
    expect(await verifyPrintToken(signRenderHandoffToken("/print/public"), "/print/public")).toBe(false);
    expect(verifyRenderHandoffToken(await signPrintToken("job-1"), "job-1")).toBe(false);
  });
});
