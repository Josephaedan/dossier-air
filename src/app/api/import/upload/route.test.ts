import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { backupPath } from "@/lib/backup-paths";
import { getSession } from "@/lib/auth/session";

import { POST } from "./route";

vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));
vi.mock("@vercel/blob/client", () => ({
  handleUpload: vi.fn(async ({ body, onBeforeGenerateToken }: { body: { payload: { pathname: string } }; onBeforeGenerateToken: (pathname: string) => Promise<unknown> }) => {
    await onBeforeGenerateToken(body.payload.pathname);
    return { type: "blob.generate-client-token", clientToken: "token" };
  }),
}));

const upload = (pathname: string, headers: Record<string, string> = {}) =>
  POST(
    new NextRequest("http://localhost:3000/api/import/upload", {
      method: "POST",
      body: JSON.stringify({ type: "blob.generate-client-token", payload: { pathname, callbackUrl: "x", multipart: false, clientPayload: null } }),
      headers: { origin: "http://localhost:3000", host: "localhost:3000", "content-type": "application/json", ...headers },
    }),
    undefined,
  );

beforeEach(() => {
  vi.mocked(getSession).mockResolvedValue({ persistent: false, issuedAt: new Date(), expiresAt: new Date() });
});

describe("POST /api/import/upload (A9)", () => {
  it("issues a client token for a staged import", async () => {
    const response = await upload("imports/0b6f.json");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ clientToken: "token" });
  });

  it("refuses to issue a token for any other path", async () => {
    const response = await upload(backupPath("dossier-backup-nightly-2026-09-28-030000.json"));
    expect(response.status).toBe(400);
  });

  it("refuses signed-out visitors", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    expect((await upload("imports/0b6f.json")).status).toBe(401);
  });
});
