import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestClient, resetDatabase } from "@/test/db";

// Reading a Google Doc as text (D1) against a test database, with Google's
// HTTP answered by a fake fetch.

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({
  env: { DOSSIER_SECRET: "s".repeat(40), DOSSIER_GOOGLE_CLIENT_ID: "client", DOSSIER_GOOGLE_CLIENT_SECRET: "secret" },
}));

import { encryptSecret, GOOGLE_TOKEN } from "@/lib/secrets";

import { GoogleError } from "./errors";
import { exportDocText } from "./docs";

const prisma = () => db.client!;
const DOC = "1AbC_def-GHI2345jklMNOP6789qrstUVWX";
const DRIVE = "https://www.googleapis.com/auth/drive.readonly";
const GMAIL_ONLY = "openid email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly";

let answer: (url: string, init?: RequestInit) => Response;
let asked: { url: string; init?: RequestInit }[];

beforeEach(async () => {
  await resetDatabase(prisma());
  asked = [];
  answer = () => new Response("not found", { status: 404 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      asked.push({ url: String(url), init });
      if (String(url).startsWith("https://oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "access", expires_in: 3600, scope: "" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return answer(String(url), init);
    }),
  );
  (globalThis as { googleTokens?: Map<string, unknown> }).googleTokens?.clear();
});

afterEach(() => vi.unstubAllGlobals());
afterAll(async () => prisma().$disconnect());

async function connect(scopes: string) {
  await prisma().googleAccount.create({ data: { email: "jane@gmail.com", refreshTokenEnc: encryptSecret(GOOGLE_TOKEN, "refresh", "s".repeat(40)), scopes } });
}

describe("reading a Google Doc (D1)", () => {
  it("exports the Doc as plain text with the Owner's connection, read-only", async () => {
    await connect(`${GMAIL_ONLY} ${DRIVE}`);
    answer = () => new Response("Jane Doe\nDesign Lead, Acme Payments", { status: 200, headers: { "content-type": "text/plain" } });
    expect(await exportDocText(DOC)).toBe("Jane Doe\nDesign Lead, Acme Payments");
    const call = asked.find((entry) => entry.url.includes("/drive/v3/"))!;
    const url = new URL(call.url);
    expect(url.origin).toBe("https://www.googleapis.com");
    expect(url.pathname).toBe(`/drive/v3/files/${DOC}/export`);
    expect(url.searchParams.get("mimeType")).toBe("text/plain");
    expect((call.init?.headers as Record<string, string>).authorization).toBe("Bearer access");
  });

  it("asks Google for nothing when the Drive permission hasn't been given", async () => {
    await connect(GMAIL_ONLY);
    const failure = await exportDocText(DOC).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GoogleError);
    expect((failure as GoogleError).problem).toBe("missing-scope");
    expect((failure as GoogleError).status).toBeUndefined();
    expect(asked.some((entry) => entry.url.includes("/drive/v3/"))).toBe(false);
  });

  it("says when Google refuses the Doc, and keeps Google's status", async () => {
    await connect(`${GMAIL_ONLY} ${DRIVE}`);
    answer = () => new Response(JSON.stringify({ error: { errors: [{ reason: "insufficientFilePermissions" }] } }), { status: 403, headers: { "content-type": "application/json" } });
    const failure = await exportDocText(DOC).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GoogleError);
    expect((failure as GoogleError).status).toBe(403);
  });

  it("says when the Doc isn't there", async () => {
    await connect(`${GMAIL_ONLY} ${DRIVE}`);
    const failure = await exportDocText(DOC).catch((error: unknown) => error);
    expect((failure as GoogleError).status).toBe(404);
  });

  it("needs a connected Google account", async () => {
    const failure = await exportDocText(DOC).catch((error: unknown) => error);
    expect((failure as GoogleError).problem).toBe("not-connected");
  });
});
