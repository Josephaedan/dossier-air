import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { isAiConfigured } from "@/lib/ai/config";
import { getSession } from "@/lib/auth/session";
import { discardProfileImports } from "@/lib/jobs/import-profile";
import { startJob } from "@/lib/jobs/runner";
import { createTestClient, resetDatabase } from "@/test/db";
import { encryptSecret, GOOGLE_TOKEN } from "@/lib/secrets";

import { POST } from "./route";

// Resume import from a Google Doc (D1): the link is read through the Owner's
// Google connection, with Google's HTTP answered by a fake fetch.

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({
  env: { DOSSIER_SECRET: "s".repeat(40), DOSSIER_GOOGLE_CLIENT_ID: "client", DOSSIER_GOOGLE_CLIENT_SECRET: "secret" },
}));
vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/ai/config", () => ({ isAiConfigured: vi.fn(async () => true) }));
vi.mock("@/lib/jobs/runner", () => ({ startJob: vi.fn(async () => "job-1"), defineJob: (definition: unknown) => definition }));
vi.mock("@/lib/jobs/import-profile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jobs/import-profile")>()),
  discardProfileImports: vi.fn(async () => {}),
}));

const prisma = () => db.client!;
const DOC = "1AbC_def-GHI2345jklMNOP6789qrstUVWX";
const DOC_LINK = `https://docs.google.com/document/d/${DOC}/edit?usp=sharing`;
const DRIVE = "https://www.googleapis.com/auth/drive.readonly";
const GMAIL = "openid email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly";
const RESUME = ["Jane Doe", "Design Lead, Acme Payments, 2021 – present", "Led the redesign of the payout flow for merchants"].join("\n");

const reply = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/plain" } });
let drive: (url: URL) => Response;
let token: () => Response;
let asked: string[];

const post = (body: unknown) =>
  POST(
    new NextRequest("http://localhost:3000/api/profile/import/google-doc", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { origin: "http://localhost:3000", host: "localhost:3000", "content-type": "application/json" },
    }),
    undefined,
  );

async function connect(scopes: string) {
  await prisma().googleAccount.create({ data: { email: "jane@gmail.com", refreshTokenEnc: encryptSecret(GOOGLE_TOKEN, "refresh", "s".repeat(40)), scopes } });
}

beforeEach(async () => {
  await resetDatabase(prisma());
  vi.mocked(getSession).mockResolvedValue({ persistent: false, issuedAt: new Date(), expiresAt: new Date() });
  vi.mocked(isAiConfigured).mockResolvedValue(true);
  vi.mocked(startJob).mockClear();
  vi.mocked(discardProfileImports).mockClear();
  asked = [];
  drive = () => reply("not found", 404);
  token = () => new Response(JSON.stringify({ access_token: "access", expires_in: 3600, scope: "" }), { status: 200, headers: { "content-type": "application/json" } });
  (globalThis as { googleTokens?: Map<string, unknown> }).googleTokens?.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      asked.push(url.origin + url.pathname);
      if (url.origin === "https://oauth2.googleapis.com") return token();
      if (url.origin === "https://www.googleapis.com") return drive(url);
      return new Response("unexpected", { status: 599 });
    }),
  );
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await prisma().$disconnect();
});

describe("POST /api/profile/import/google-doc (D1)", () => {
  it("reads the Doc through the Owner's connection and starts the import with its text", async () => {
    await connect(`${GMAIL} ${DRIVE}`);
    drive = (url) => (url.pathname === `/drive/v3/files/${DOC}/export` && url.searchParams.get("mimeType") === "text/plain" ? reply(RESUME) : reply("not found", 404));
    const response = await post({ link: DOC_LINK });
    expect(await response.json()).toEqual({ jobId: "job-1" });
    expect(startJob).toHaveBeenCalledWith(expect.objectContaining({ type: "import-profile" }), { resume: RESUME }, { key: "profile-import" });
    // Earlier readings go first, as for a file.
    expect(vi.mocked(discardProfileImports).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(startJob).mock.invocationCallOrder[0]);
  });

  it("refuses a link that isn't a Google Doc, and fetches nothing", async () => {
    await connect(`${GMAIL} ${DRIVE}`);
    for (const link of ["https://example.com/resume.pdf", "https://docs.google.com/spreadsheets/d/1AbC_def-GHI2345jklMNOP6789qrstUVWX/edit"]) {
      const response = await post({ link });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toMatch(/isn't a Google Docs link/);
    }
    expect(asked).toEqual([]);
    expect(startJob).not.toHaveBeenCalled();
  });

  it("asks for the Drive permission the first time, and reads nothing until it's given", async () => {
    await connect(GMAIL);
    const response = await post({ link: DOC_LINK });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.allow).toBe("docs");
    expect(asked.some((path) => path.includes("/drive/"))).toBe(false);
    expect(startJob).not.toHaveBeenCalled();
  });

  it("says to try again when Google fails for its own reasons, and doesn't blame sharing", async () => {
    await connect(`${GMAIL} ${DRIVE}`);
    drive = () => reply("Internal error", 500);
    const response = await post({ link: DOC_LINK });
    expect(response.status).toBe(400);
    const error = (await response.json()).error;
    expect(error).toMatch(/Try again/);
    expect(error).not.toMatch(/shared with you/);
    expect(startJob).not.toHaveBeenCalled();
  });

  it("says the Doc is too big, when Google's answer is over its limit", async () => {
    await connect(`${GMAIL} ${DRIVE}`);
    drive = () => new Response("", { status: 200, headers: { "content-length": String(31 * 1024 * 1024) } });
    const response = await post({ link: DOC_LINK });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/too big/);
    expect(startJob).not.toHaveBeenCalled();
  });

  it("asks to reconnect Google when it no longer accepts the access", async () => {
    await connect(`${GMAIL} ${DRIVE}`);
    token = () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400, headers: { "content-type": "application/json" } });
    const response = await post({ link: DOC_LINK });
    expect(response.status).toBe(409);
    const error = (await response.json()).error;
    expect(error).toMatch(/Reconnect Google/);
    expect(error).toContain("File → Download → PDF");
    expect(startJob).not.toHaveBeenCalled();
  });

  it("suggests the PDF download when Google isn't connected", async () => {
    const response = await post({ link: DOC_LINK });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("File → Download → PDF");
    expect(startJob).not.toHaveBeenCalled();
  });

  it("suggests the PDF download when Google refuses the Doc", async () => {
    await connect(`${GMAIL} ${DRIVE}`);
    drive = () => reply(JSON.stringify({ error: { errors: [{ reason: "insufficientFilePermissions" }] } }), 403);
    const response = await post({ link: DOC_LINK });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("File → Download → PDF");
    expect(startJob).not.toHaveBeenCalled();
  });

  it("only ever calls Google's own addresses", async () => {
    await connect(`${GMAIL} ${DRIVE}`);
    drive = () => reply(RESUME);
    await post({ link: "https://docs.google.com/document/d/1AbC_def-GHI2345jklMNOP6789qrstUVWX/edit" });
    expect(asked.every((path) => path.startsWith("https://www.googleapis.com/drive/") || path.startsWith("https://oauth2.googleapis.com/"))).toBe(true);
  });
});
