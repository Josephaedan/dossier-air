import { describe, expect, it, vi } from "vitest";

import { signPrintToken } from "@/lib/pdf/print-token";
import { RENDER_HANDOFF_HEADER, signRenderHandoffToken } from "@/lib/public-resume/handoff-token";

import { POST } from "./route";

// Refused before any database work: a stranger's call must cost nothing.
const touched = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: () => (touched.count++, () => { throw new Error("database used"); }) }) }));
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));

const call = (headers: Record<string, string>, body: unknown = { jobId: "job-1" }) =>
  POST(new Request("https://dossier.example.com/api/internal/render-latest-resume", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));

describe("POST /api/internal/render-latest-resume refuses bad tokens (#62)", () => {
  it.each([
    ["no token", () => ({}) as Record<string, string>],
    ["a garbage token", () => ({ [RENDER_HANDOFF_HEADER]: "garbage" })],
    ["a token for another job", () => ({ [RENDER_HANDOFF_HEADER]: signRenderHandoffToken("job-2") })],
    ["a token of another secret", () => ({ [RENDER_HANDOFF_HEADER]: signRenderHandoffToken("job-1", { secret: "x".repeat(32) }) })],
    ["an expired token", () => ({ [RENDER_HANDOFF_HEADER]: signRenderHandoffToken("job-1", { now: new Date(Date.now() - 3_600_000) }) })],
  ])("with %s", async (_name, headers) => {
    expect((await call(headers())).status).toBe(401);
    expect(touched.count).toBe(0);
  });

  it("with a print token", async () => {
    expect((await call({ [RENDER_HANDOFF_HEADER]: await signPrintToken("job-1") })).status).toBe(401);
    expect(touched.count).toBe(0);
  });

  it("with the token in the URL instead of the header", async () => {
    const token = signRenderHandoffToken("job-1");
    const response = await POST(new Request(`https://dossier.example.com/api/internal/render-latest-resume?token=${token}`, { method: "POST", body: JSON.stringify({ jobId: "job-1" }) }));
    expect(response.status).toBe(401);
    expect(touched.count).toBe(0);
  });

  it("answers a body that isn't a job id with 400, also without the database", async () => {
    const headers = { [RENDER_HANDOFF_HEADER]: signRenderHandoffToken("job-1") };
    for (const body of ["not json", "{}", { jobId: 5 }, { jobId: "x".repeat(500) }]) expect((await call(headers, body)).status).toBe(400);
    expect(touched.count).toBe(0);
  });
});
