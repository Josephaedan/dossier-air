import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AiError } from "@/lib/ai/errors";
import { MockProvider } from "@/lib/ai/providers/mock";
import type { AIProvider, ChatCall } from "@/lib/ai/provider";
import { MAX_POSTING_CHARACTERS } from "@/lib/ai/tasks/prompt-parts";
import { printPublicTailoredPath } from "@/lib/pdf/pages";
import { renderPdf } from "@/lib/pdf/render";
import { cancelJob } from "@/lib/jobs/runner";
import { saveProfileSettings } from "@/lib/profiles";
import { budgetMonth, nextMonthReset } from "@/lib/public-resume/budget";
import { loadPublicResumeDocument } from "@/lib/public-resume/document";
import { POSTING_FILE_MESSAGES, POSTING_UPLOAD_MAX_BYTES } from "@/lib/public-resume/posting-file";
import { DAY_MS, hashVisitorIp, HOUR_MS } from "@/lib/public-resume/rate-limit";
import { latestResumeTiming } from "@/lib/public-resume/render-job";
import { changePublicResume } from "@/lib/public-resume/settings";
import { readTailoredSnapshot, TAILORED_PDF_HOLD_MS } from "@/lib/public-resume/tailored-pdf";
import { DEFAULT_SECTION_LAYOUT } from "@/lib/resume-sections";
import { saveSettings } from "@/lib/settings-data";
import type { UsageSink } from "@/lib/usage";
import { testBlobStore } from "@/test/blob";
import { createTestClient, resetDatabase } from "@/test/db";
import { docxWith, pdfWith } from "@/test/resume-files";
import { factorsAnswer } from "@/test/scoring";

import { seedBuiltIns } from "../../../../../prisma/seed/built-ins";

import { GET as GET_PDF, OPTIONS as OPTIONS_PDF } from "./[id]/route";
import { OPTIONS, POST } from "./route";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
const ai = vi.hoisted(() => ({ current: undefined as unknown, calls: [] as ChatCall[] }));
const botid = vi.hoisted(() => ({
  checkBotId: vi.fn(async () => ({ isHuman: true, isBot: false, isVerifiedBot: false, bypassed: false })),
}));
const vercel = vi.hoisted(() => ({ onVercel: vi.fn(() => false) }));

vi.mock("botid/server", () => ({ checkBotId: botid.checkBotId }));
vi.mock("@/lib/pdf/browser-launch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pdf/browser-launch")>()),
  onVercel: vercel.onVercel,
}));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));
vi.mock("@/lib/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai")>()),
  getAiProvider: async (onUsage?: UsageSink) => {
    const base = ai.current as AIProvider;
    return {
      kind: base.kind,
      model: base.model,
      test: base.test.bind(base),
      listModels: base.listModels.bind(base),
      complete: (async (request: Parameters<AIProvider["complete"]>[0]) => {
        const result = await base.complete(request);
        onUsage?.({ task: request.task, provider: "OPENAI", model: "gpt-4o", input: 100_000, output: 10_000 });
        return result;
      }) as AIProvider["complete"],
    };
  },
}));
vi.mock("@/lib/ai/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/config")>()),
  isAiConfigured: async () => true,
}));
vi.mock("@/lib/pdf/render", () => ({
  // The Latest resume's render, which also brings a PNG of its first page (#21).
  renderPdfWithPreview: vi.fn(async () => {
    const { profile, theme } = await loadPublicResumeDocument();
    return { pdf: new TextEncoder().encode(`%PDF ${theme.id} ${JSON.stringify(profile.basics)}`), preview: new Uint8Array([137, 80, 78, 71]) };
  }),
  renderPdf: vi.fn(async (path: string) => {
    if (path.startsWith("/print/public-tailored/")) {
      const id = path.slice("/print/public-tailored/".length);
      const snapshot = await readTailoredSnapshot(id);
      if (!snapshot) throw new Error(`Missing snapshot for ${id}`);
      const summary = snapshot.units.find((unit) => unit.id === "summary")?.text ?? "";
      return new TextEncoder().encode(
        `%PDF TAILORED ${JSON.stringify({ theme: snapshot.theme.id, headline: snapshot.profile.basics.headline, summary, basics: snapshot.profile.basics, references: snapshot.profile.references, language: snapshot.language })}`,
      );
    }
    const { profile, theme } = await loadPublicResumeDocument();
    return new TextEncoder().encode(`%PDF ${theme.id} ${JSON.stringify(profile.basics)}`);
  }),
}));

const prisma = () => db.client!;
const ME = "https://me.example";
const POSTING = "Senior Backend Engineer at Northwind\n- 5+ years TypeScript\n- Kubernetes experience";

type SseEvent = { event: string; data: unknown };

async function readSse(response: Response): Promise<SseEvent[]> {
  const raw = await response.text();
  return raw
    .split("\n\n")
    .filter((chunk) => chunk.trim().length > 0)
    .map((chunk) => {
      const lines = chunk.split("\n");
      const event = lines.find((line) => line.startsWith("event: "))?.slice("event: ".length) ?? "message";
      const dataLine = lines.find((line) => line.startsWith("data: "))?.slice("data: ".length) ?? "null";
      return { event, data: JSON.parse(dataLine) };
    });
}

const postRequest = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://dossier.example/api/public/tailor", {
    method: "POST",
    headers: { host: "dossier.example", "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const postFormRequest = (form: FormData, headers: Record<string, string> = {}) =>
  new Request("https://dossier.example/api/public/tailor", {
    method: "POST",
    headers: { host: "dossier.example", ...headers },
    body: form,
  });

const fileForm = (bytes: Uint8Array, filename: string, type: string) => {
  const form = new FormData();
  form.set("file", new File([Buffer.from(bytes)], filename, { type }));
  return form;
};

const pdfRequest = (id: string, headers: Record<string, string> = {}, method = "GET") =>
  new Request(`https://dossier.example/api/public/tailor/${id}`, {
    method,
    headers: { host: "dossier.example", ...headers },
  });

const pdfContext = (id: string) => ({ params: Promise.resolve({ id }) });
const text = async (response: Response) => new TextDecoder().decode(new Uint8Array(await response.arrayBuffer()));

function installMockAi(overrides: {
  isPosting?: boolean;
  language?: string | null;
  summary?: string;
  requirements?: Array<{ line: number; kind: "must" | "nice" | "other"; covered: boolean; evidence: string; skill: string }>;
  onTailor?: () => void;
} = {}) {
  ai.calls = [];
  ai.current = new MockProvider({
    reply: (call) => {
      ai.calls.push(call);
      if (call.json?.name === "extracted_posting") {
        return {
          title: "Senior Backend Engineer · Northwind",
          company: "Northwind",
          role: "Senior Backend Engineer",
          location: "Amsterdam",
          mode: "Hybrid",
          salary: null,
          deadline: null,
          requirements: [
            { text: "5+ years TypeScript", kind: "skill", skill: "TypeScript", years: null, language: null },
            { text: "Kubernetes experience", kind: "skill", skill: "Kubernetes", years: null, language: null },
          ],
          asksForReferences: false,
          language: overrides.language === undefined ? "English" : overrides.language,
          isPosting: overrides.isPosting ?? true,
        };
      }
      if (call.json?.name === "posting_factors") {
        return {
          ...factorsAnswer(call, "high"),
          requirements: overrides.requirements ?? [
            { line: 1, kind: "must", covered: true, evidence: "Senior Engineer at Acme", skill: "TypeScript" },
            { line: 2, kind: "must", covered: false, evidence: "", skill: "Kubernetes" },
          ],
        };
      }
      if (call.json?.name === "tailored_resume") {
        overrides.onTailor?.();
        return {
          summary: overrides.summary ?? "Backend engineer focused on TypeScript APIs at Acme.",
          summaryServes: [1],
          roles: [{ id: "exp-1", bullets: [{ text: "Built TypeScript APIs at Acme.", serves: [1] }] }],
          projects: [],
          skills: ["TypeScript"],
          education: [],
        };
      }
      throw new Error(`Unexpected AI schema: ${call.json?.name}`);
    },
  });
}

beforeEach(async () => {
  latestResumeTiming.ms = 60_000;
  botid.checkBotId.mockReset();
  botid.checkBotId.mockResolvedValue({ isHuman: true, isBot: false, isVerifiedBot: false, bypassed: false });
  vercel.onVercel.mockReset();
  vercel.onVercel.mockReturnValue(false);
  vi.mocked(renderPdf).mockClear();
  testBlobStore.clear();
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  await prisma().profile.update({
    where: { id: "first" },
    data: {
      headline: "Staff Backend Engineer",
      summary: "Original public summary.",
      levelFrom: "senior",
      levelTo: "lead",
    },
  });
  await prisma().experience.create({
    data: {
      id: "exp-1",
      profileId: "first",
      role: "Senior Engineer",
      company: "Acme",
      location: "Utrecht",
      bullets: "Built TypeScript APIs at Acme.",
      startYear: 2020,
      current: true,
    },
  });
  await prisma().skill.create({ data: { id: "skill-1", profileId: "first", name: "TypeScript", group: "Languages" } });
  await prisma().reference.create({
    data: { id: "ref-1", profileId: "first", name: "Secret Referee", relation: "Manager", company: "Acme", email: "ref@example.com", phone: "0600000000" },
  });
  // A second, private profile whose facts must never leak when "first" is the Public profile.
  await prisma().profile.create({ data: { id: "private-profile", name: "Private", sort: 1, headline: "Private Designer", summary: "Private secret summary." } });
  await prisma().experience.create({
    data: {
      id: "exp-private",
      profileId: "private-profile",
      role: "Lead Designer",
      company: "SecretCorp",
      bullets: "Designed private things.",
      startYear: 2022,
      current: true,
    },
  });
  await prisma().profileField.createMany({
    data: [
      { key: "name", value: "Jane Doe" },
      { key: "email", value: "jane@example.com" },
      { key: "phone", value: "+31 6 1234 5678" },
      { key: "address", value: "12 Canal Street" },
      { key: "city", value: "Utrecht" },
    ],
  });
  installMockAi();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const { id } of await prisma().job.findMany({ select: { id: true } })) await cancelJob(id);
});
afterAll(() => prisma().$disconnect());

describe("POST /api/public/tailor: access & CORS", () => {
  it("answers 404 while the Public resume is off or its Public profile is deleted", async () => {
    const offRes = await POST(postRequest({ posting: POSTING }, { origin: ME }), undefined as never);
    const offOpt = await OPTIONS(new Request("https://dossier.example/api/public/tailor", { method: "OPTIONS", headers: { host: "dossier.example", origin: ME } }), undefined as never);
    expect(offRes.status).toBe(404);
    expect(offOpt.status).toBe(404);
    expect(offRes.headers.get("access-control-allow-origin")).toBeNull();

    await changePublicResume({ on: true, profileId: "private-profile" });
    await prisma().profile.delete({ where: { id: "private-profile" } });
    expect((await POST(postRequest({ posting: POSTING }), undefined as never)).status).toBe(404);
  });

  it("allows POST preflight for an allowed site and refuses disallowed origins", async () => {
    await changePublicResume({ on: true });
    await saveSettings({ publicOrigins: [ME] });

    const allowed = await OPTIONS(
      new Request("https://dossier.example/api/public/tailor", {
        method: "OPTIONS",
        headers: { host: "dossier.example", origin: ME, "access-control-request-method": "POST" },
      }),
      undefined as never,
    );
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(ME);
    expect(allowed.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS");

    const refused = await POST(postRequest({ posting: POSTING }, { origin: "https://evil.example" }), undefined as never);
    expect(refused.status).toBe(403);
    expect(refused.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("rejects malformed JSON and missing or empty postings with 400", async () => {
    await changePublicResume({ on: true });
    for (const body of ["{not-json", {}, { posting: "" }, { posting: "   " }]) {
      const response = await POST(postRequest(body), undefined as never);
      expect(response.status).toBe(400);
    }
    expect(ai.calls).toHaveLength(0);
  });

  it("rejects oversized postings exceeding MAX_POSTING_CHARACTERS with 400 without calling AI", async () => {
    await changePublicResume({ on: true });
    const response = await POST(postRequest({ posting: "a".repeat(MAX_POSTING_CHARACTERS + 1) }), undefined as never);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Keep the job posting under 20,000 characters.",
      kind: "too-large",
    });
    expect(ai.calls).toHaveLength(0);
  });
});

describe("POST /api/public/tailor: abuse guards (#17)", () => {
  it("rejects automated bot requests with 403 on Vercel before rate limit or AI calls", async () => {
    await changePublicResume({ on: true });
    await saveSettings({ publicOrigins: [ME] });
    vercel.onVercel.mockReturnValue(true);
    botid.checkBotId.mockResolvedValue({ isHuman: false, isBot: true, isVerifiedBot: false, bypassed: false });

    const response = await POST(
      postRequest({ posting: POSTING }, { origin: ME, "x-forwarded-for": "203.0.113.55" }),
      undefined as never,
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBe(ME);
    expect(await response.json()).toEqual({
      error: "Automated requests aren't allowed. Try again from a regular browser.",
      kind: "bot",
    });
    expect(ai.calls).toHaveLength(0);
    expect(await prisma().visitorRateLimit.count()).toBe(0);
  });

  it("skips BotID off Vercel so self-hosted production runs do not 500", async () => {
    await changePublicResume({ on: true });
    vercel.onVercel.mockReturnValue(false);
    botid.checkBotId.mockRejectedValue(new Error("The 'x-vercel-oidc-token' header is missing"));

    const response = await POST(postRequest({ posting: POSTING }), undefined as never);
    expect(response.status).toBe(200);
    await readSse(response);
    expect(botid.checkBotId).not.toHaveBeenCalled();
  });

  it("refuses oversized raw bodies (>256 KB) and >20,000 char postings without consuming the rate limit", async () => {
    await changePublicResume({ on: true });
    const headers = { "x-forwarded-for": "203.0.113.66" };

    const hugeHeader = await POST(
      postRequest({ posting: POSTING }, { ...headers, "content-length": String(256 * 1024 + 1) }),
      undefined as never,
    );
    expect(hugeHeader.status).toBe(400);
    expect(await hugeHeader.json()).toEqual({
      error: "Keep the job posting under 20,000 characters.",
      kind: "too-large",
    });

    const hugeBody = await POST(
      postRequest(JSON.stringify({ posting: "x".repeat(260 * 1024) }), headers),
      undefined as never,
    );
    expect(hugeBody.status).toBe(400);
    expect(await hugeBody.json()).toEqual({
      error: "Keep the job posting under 20,000 characters.",
      kind: "too-large",
    });

    const overLimit = await POST(
      postRequest({ posting: "a".repeat(MAX_POSTING_CHARACTERS + 1) }, headers),
      undefined as never,
    );
    expect(overLimit.status).toBe(400);
    expect(await overLimit.json()).toEqual({
      error: "Keep the job posting under 20,000 characters.",
      kind: "too-large",
    });

    expect(ai.calls).toHaveLength(0);
    expect(await prisma().visitorRateLimit.count()).toBe(0);
  });

  it("returns 429 with Retry-After and Access-Control-Expose-Headers on the 4th request in an hour, storing only a hashed IP", async () => {
    await changePublicResume({ on: true });
    await saveSettings({ publicOrigins: [ME] });
    const ip = "203.0.113.77";
    const headers = { origin: ME, "x-forwarded-for": ip };

    for (let i = 0; i < 3; i++) {
      const response = await POST(postRequest({ posting: POSTING }, headers), undefined as never);
      expect(response.status).toBe(200);
      await readSse(response);
    }

    const callsBeforeLimit = ai.calls.length;
    const fourth = await POST(postRequest({ posting: POSTING }, headers), undefined as never);
    expect(fourth.status).toBe(429);
    expect(fourth.headers.get("access-control-allow-origin")).toBe(ME);
    expect(fourth.headers.get("access-control-expose-headers")).toBe("Retry-After");
    const retryAfter = Number(fourth.headers.get("retry-after"));
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(3600);

    const payload = (await fourth.json()) as { error: string; kind: string; retryAfterSeconds: number };
    expect(payload.kind).toBe("rate-limit");
    expect(payload.retryAfterSeconds).toBe(retryAfter);
    expect(payload.error).toMatch(/^You've reached the limit for tailored resumes\. Try again in \d+ (minute|minutes|hour|hours)\.$/);
    expect(ai.calls).toHaveLength(callsBeforeLimit);

    const rows = await prisma().visitorRateLimit.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].ipHash).toBe(hashVisitorIp(ip));
    expect(JSON.stringify(rows)).not.toContain(ip);
  });

  it("returns 429 on the 11th request within 24 hours with Retry-After and day message", async () => {
    await changePublicResume({ on: true });
    const ip = "203.0.113.88";
    const now = Date.now();
    // Seed 10 allowed hits spaced 2 hours apart inside the last 24 hours.
    const hits = Array.from({ length: 10 }, (_, i) => now - DAY_MS + (i + 1) * 2 * HOUR_MS);
    await prisma().visitorRateLimit.create({
      data: { ipHash: hashVisitorIp(ip), hits },
    });

    const response = await POST(postRequest({ posting: POSTING }, { "x-forwarded-for": ip }), undefined as never);
    expect(response.status).toBe(429);
    expect(response.headers.get("access-control-expose-headers")).toBe("Retry-After");
    const retryAfter = Number(response.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(3600);

    const payload = (await response.json()) as { error: string; kind: string; retryAfterSeconds: number };
    expect(payload.kind).toBe("rate-limit");
    expect(payload.retryAfterSeconds).toBe(retryAfter);
    expect(payload.error).toMatch(/^You've reached the limit for tailored resumes\. Try again in \d+ hours\.$/);
    expect(ai.calls).toHaveLength(0);
  });
});

describe("POST /api/public/tailor: uploaded postings (#19)", () => {
  it.each([
    {
      label: "PDF",
      bytes: () => pdfWith(POSTING.split("\n")),
      filename: "posting.pdf",
      mimeType: "application/pdf",
    },
    {
      label: "Word (.docx)",
      bytes: () => docxWith(POSTING.split("\n")),
      filename: "posting.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    },
    {
      label: "plain text (.txt)",
      bytes: () => new TextEncoder().encode(POSTING),
      filename: "posting.txt",
      mimeType: "text/plain",
    },
    {
      label: "Markdown (.md)",
      bytes: () => new TextEncoder().encode(`# Senior Backend Engineer at Northwind\n\n- 5+ years **TypeScript**\n- Kubernetes experience`),
      filename: "posting.md",
      mimeType: "text/markdown",
    },
  ])("accepts an uploaded $label posting and streams Match notes and PDF link", async ({ bytes, filename, mimeType }) => {
    await changePublicResume({ on: true, themeId: "classic" });
    await saveSettings({ publicOrigins: [ME] });

    const response = await POST(postFormRequest(fileForm(bytes(), filename, mimeType), { origin: ME }), undefined as never);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(response.headers.get("access-control-allow-origin")).toBe(ME);

    const events = await readSse(response);
    expect(events.filter((e) => e.event === "progress").map((e) => (e.data as { step: string }).step)).toEqual([
      "reading",
      "matching",
      "writing",
      "rendering",
    ]);
    const result = events.find((e) => e.event === "result")!.data as {
      pdfUrl: string;
      matchNotes: { band: string; hit: number; total: number };
    };
    expect(result.matchNotes.band).toBe("Good fit");
    expect(result.matchNotes.hit).toBe(1);
    expect(result.matchNotes.total).toBe(2);

    // Extracted text actually flowed into the AI extraction call.
    const extractPrompt = ai.calls.find((call) => call.json?.name === "extracted_posting")!.messages[0].content;
    expect(extractPrompt).toContain("Senior Backend Engineer at Northwind");
    expect(extractPrompt).toContain("Kubernetes experience");

    const id = new URL(result.pdfUrl).pathname.split("/").pop()!;
    const pdfResponse = await GET_PDF(pdfRequest(id, { origin: ME }), pdfContext(id));
    expect(pdfResponse.status).toBe(200);
    expect(pdfResponse.headers.get("content-type")).toBe("application/pdf");
  });

  it("accepts pasted posting text in the multipart posting field", async () => {
    await changePublicResume({ on: true });
    const form = new FormData();
    form.set("posting", POSTING);

    const response = await POST(postFormRequest(form), undefined as never);
    expect(response.status).toBe(200);
    const events = await readSse(response);
    expect(events.some((e) => e.event === "result")).toBe(true);
  });

  it("uses the multipart posting field when file is an empty unselected input, and rejects when posting is absent", async () => {
    await changePublicResume({ on: true });

    const withPosting = new FormData();
    withPosting.set("file", new File([], "", { type: "application/octet-stream" }));
    withPosting.set("posting", POSTING);
    const response = await POST(postFormRequest(withPosting), undefined as never);
    expect(response.status).toBe(200);
    const events = await readSse(response);
    expect(events.some((e) => e.event === "result")).toBe(true);

    // Browser form submissions send filename="" which parses back as a 0-byte unnamed File.
    const boundary = "empty-file-boundary";
    const browserBody = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename=""',
      "Content-Type: application/octet-stream",
      "",
      "",
      `--${boundary}`,
      'Content-Disposition: form-data; name="posting"',
      "",
      POSTING,
      `--${boundary}--`,
      "",
    ].join("\r\n");
    const browserResponse = await POST(
      new Request("https://dossier.example/api/public/tailor", {
        method: "POST",
        headers: { host: "dossier.example", "content-type": `multipart/form-data; boundary=${boundary}` },
        body: browserBody,
      }),
      undefined as never,
    );
    expect(browserResponse.status).toBe(200);
    expect((await readSse(browserResponse)).some((e) => e.event === "result")).toBe(true);

    const withoutPosting = new FormData();
    withoutPosting.set("file", new File([], "", { type: "application/octet-stream" }));
    const emptyResponse = await POST(postFormRequest(withoutPosting), undefined as never);
    expect(emptyResponse.status).toBe(400);
  });

  it("rejects unsupported file types with 400 and makes zero AI calls", async () => {
    await changePublicResume({ on: true });
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const response = await POST(postFormRequest(fileForm(png, "posting.png", "image/png")), undefined as never);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: POSTING_FILE_MESSAGES.wrongType });
    expect(ai.calls).toHaveLength(0);
  });

  it("rejects uploads over 4 MB with 413 (both by content-length and actual bytes) and makes zero AI calls", async () => {
    await changePublicResume({ on: true });

    const byHeader = await POST(
      postFormRequest(fileForm(new TextEncoder().encode(POSTING), "posting.txt", "text/plain"), {
        "content-length": String(POSTING_UPLOAD_MAX_BYTES + 64 * 1024 + 1),
      }),
      undefined as never,
    );
    expect(byHeader.status).toBe(413);
    expect(await byHeader.json()).toEqual({ error: POSTING_FILE_MESSAGES.tooBig });

    const bySize = await POST(
      postFormRequest(fileForm(new Uint8Array(POSTING_UPLOAD_MAX_BYTES + 1), "huge.pdf", "application/pdf")),
      undefined as never,
    );
    expect(bySize.status).toBe(413);
    expect(await bySize.json()).toEqual({ error: POSTING_FILE_MESSAGES.tooBig });
    expect(ai.calls).toHaveLength(0);
  });

  it("rejects uploaded files whose extracted text exceeds MAX_POSTING_CHARACTERS with 400 and kind too-large before any AI call", async () => {
    await changePublicResume({ on: true });
    const tooLong = new TextEncoder().encode("a".repeat(MAX_POSTING_CHARACTERS + 1));
    const response = await POST(postFormRequest(fileForm(tooLong, "long.txt", "text/plain")), undefined as never);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: POSTING_FILE_MESSAGES.tooLarge,
      kind: "too-large",
    });
    expect(ai.calls).toHaveLength(0);
  });

  it("rejects malformed multipart bodies and missing fields with 400 and makes zero AI calls", async () => {
    await changePublicResume({ on: true });

    const malformed = await POST(
      new Request("https://dossier.example/api/public/tailor", {
        method: "POST",
        headers: { host: "dossier.example", "content-type": "multipart/form-data; boundary=broken" },
        body: "not valid multipart",
      }),
      undefined as never,
    );
    expect(malformed.status).toBe(400);

    const empty = await POST(postFormRequest(new FormData()), undefined as never);
    expect(empty.status).toBe(400);
    expect(ai.calls).toHaveLength(0);
  });
});

describe("POST /api/public/tailor: stream, Match notes, and PDF", () => {
  it("streams progress steps and ends with Match notes, rewritten Summary, untouched Headline, no cover letter, and a working PDF link", async () => {
    await changePublicResume({ on: true, themeId: "classic" });
    await saveSettings({ publicOrigins: [ME] });

    const response = await POST(postRequest({ posting: POSTING }, { origin: ME }), undefined as never);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("access-control-allow-origin")).toBe(ME);
    expect(response.headers.get("vary")).toContain("Origin");

    const events = await readSse(response);
    expect(events.filter((e) => e.event === "progress").map((e) => (e.data as { step: string }).step)).toEqual([
      "reading",
      "matching",
      "writing",
      "rendering",
    ]);

    const resultEvent = events.find((e) => e.event === "result");
    expect(resultEvent).toBeDefined();
    const result = resultEvent!.data as {
      pdfUrl: string;
      matchNotes: { band: string; hit: number; total: number; met: Array<{ requirement: string; note: string | null }>; gaps: Array<{ requirement: string; note: string | null }> };
      headline: string;
      summary: string;
      unverified: Array<{ label: string; facts: string[] }>;
    };

    expect(result).not.toHaveProperty("coverLetter");
    expect(result).not.toHaveProperty("letter");
    expect(result.headline).toBe("Staff Backend Engineer");
    expect(result.summary).toBe("Backend engineer focused on TypeScript APIs at Acme.");
    expect(result.matchNotes).toEqual({
      band: "Good fit",
      hit: 1,
      total: 2,
      met: [{ requirement: "5+ years TypeScript", note: "Senior Engineer at Acme", mustHave: true }],
      gaps: [{ requirement: "Kubernetes experience", note: null, mustHave: true }],
    });
    expect(result.unverified).toEqual([]);

    // No cover letter task was ever invoked.
    expect(ai.calls.map((call) => call.json?.name)).toEqual(["extracted_posting", "posting_factors", "tailored_resume"]);

    // Only the Public profile's facts reach the AI (never the private profile or references).
    const tailorPrompt = ai.calls.find((call) => call.json?.name === "tailored_resume")!.messages[0].content;
    expect(tailorPrompt).toContain("Acme");
    expect(tailorPrompt).not.toContain("SecretCorp");
    expect(tailorPrompt).not.toContain("Secret Referee");
    expect(tailorPrompt).not.toContain("+31 6 1234 5678");
    expect(tailorPrompt).not.toContain("12 Canal Street");

    // The PDF link points to the public download route and serves the rendered PDF without a session.
    const url = new URL(result.pdfUrl);
    expect(url.origin).toBe("https://dossier.example");
    expect(url.pathname).toMatch(/^\/api\/public\/tailor\/[0-9a-f-]{36}$/);
    const id = url.pathname.split("/").pop()!;

    expect(renderPdf).toHaveBeenCalledWith(printPublicTailoredPath(id));
    // The temporary snapshot was deleted after rendering.
    expect(testBlobStore.pathnames("public-tailored/")).toEqual([`public-tailored/${id}.pdf`]);

    const pdfResponse = await GET_PDF(pdfRequest(id, { origin: ME }), pdfContext(id));
    expect(pdfResponse.status).toBe(200);
    expect(pdfResponse.headers.get("content-type")).toBe("application/pdf");
    expect(pdfResponse.headers.get("content-disposition")).toBe('inline; filename="resume.pdf"');
    expect(pdfResponse.headers.get("cache-control")).toBe("private, no-store");
    expect(pdfResponse.headers.get("access-control-allow-origin")).toBe(ME);

    const rendered = JSON.parse((await text(pdfResponse)).slice("%PDF TAILORED ".length));
    expect(rendered.theme).toBe("classic");
    expect(rendered.headline).toBe("Staff Backend Engineer");
    expect(rendered.summary).toBe("Backend engineer focused on TypeScript APIs at Acme.");
    expect(rendered.basics.email).toBe("jane@example.com");
    expect(rendered.basics.phone).toBe("");
    expect(rendered.basics.address).toBe("");
    expect(rendered.references).toEqual([]);

    // No Owner Application row was created.
    expect(await prisma().application.count()).toBe(0);
  });

  it("applies the Owner's Public fields to the tailored PDF when phone and address are allowed", async () => {
    await changePublicResume({
      on: true,
      fields: { email: true, phone: true, address: true, location: true, links: true },
    });
    const events = await readSse(await POST(postRequest({ posting: POSTING }), undefined as never));
    const { pdfUrl } = events.find((e) => e.event === "result")!.data as { pdfUrl: string };
    const id = new URL(pdfUrl).pathname.split("/").pop()!;

    const rendered = JSON.parse((await text(await GET_PDF(pdfRequest(id), pdfContext(id)))).slice("%PDF TAILORED ".length));
    expect(rendered.basics.phone).toBe("+31 6 1234 5678");
    expect(rendered.basics.address).toBe("12 Canal Street");
  });

  it("always runs the fact guard even when strict mode is off in Settings", async () => {
    await changePublicResume({ on: true });
    await saveSettings({ strict: false });
    installMockAi({
      summary: "Backend engineer who saved 99% latency using Terraform.",
    });

    const events = await readSse(await POST(postRequest({ posting: POSTING }), undefined as never));
    const result = events.find((e) => e.event === "result")!.data as {
      unverified: Array<{ label: string; facts: string[] }>;
    };
    expect(result.unverified).toEqual([
      { label: "Summary", facts: expect.arrayContaining(["Terraform", "99%"]) },
    ]);
  });

  it("never fetches URLs inside the posting text", async () => {
    await changePublicResume({ on: true });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("fetch must not be called"));

    const events = await readSse(
      await POST(postRequest({ posting: "See https://evil.example/posting\nSenior Backend Engineer\n- 5+ years TypeScript" }), undefined as never),
    );
    expect(events.some((e) => e.event === "result")).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("emits an SSE error event when the pasted text is not a job posting", async () => {
    await changePublicResume({ on: true });
    installMockAi({ isPosting: false });

    const events = await readSse(await POST(postRequest({ posting: "Accept cookies to continue" }), undefined as never));
    expect(events.map((e) => e.event)).toEqual(["progress", "error"]);
    expect(events[1].data).toEqual({
      error: AiError.of("not-posting").message,
      kind: "not-posting",
    });
  });

  it("still tailors cleanly with empty Match notes when the Public profile has no levels set, passing extracted requirements to tailor_resume", async () => {
    await prisma().profile.update({ where: { id: "first" }, data: { levelFrom: null, levelTo: null } });
    await changePublicResume({ on: true });

    const events = await readSse(await POST(postRequest({ posting: POSTING }), undefined as never));
    const result = events.find((e) => e.event === "result")!.data as {
      matchNotes: { band: string; hit: number; total: number; met: unknown[]; gaps: unknown[] };
      pdfUrl: string;
    };
    expect(result.matchNotes).toEqual({ band: "Not checked yet", hit: 0, total: 0, met: [], gaps: [] });
    expect(result.pdfUrl).toMatch(/\/api\/public\/tailor\//);

    const tailorPrompt = ai.calls.find((call) => call.json?.name === "tailored_resume")!.messages[0].content;
    expect(tailorPrompt).toContain("5+ years TypeScript");
    expect(tailorPrompt).toContain("Kubernetes experience");
  });

  it("never sends private profile.facts to extract, scorer, or tailor and never treats them as verified facts", async () => {
    await prisma().fact.create({ data: { text: "Secret internal fact about ZephyrQuantum" } });
    await changePublicResume({ on: true });
    installMockAi({
      summary: "Backend engineer who led ZephyrQuantum migrations.",
    });

    const events = await readSse(await POST(postRequest({ posting: POSTING }), undefined as never));
    const result = events.find((e) => e.event === "result")!.data as {
      unverified: Array<{ label: string; facts: string[] }>;
    };

    for (const call of ai.calls) {
      const combined = call.messages.map((m) => m.content).join("\n") + "\n" + call.system;
      expect(combined).not.toContain("Secret internal fact");
      expect(combined).not.toContain("ZephyrQuantum");
    }
    expect(result.unverified).toEqual([
      { label: "Summary", facts: expect.arrayContaining(["ZephyrQuantum"]) },
    ]);
  });

  it("does not send onResumes: false certifications, publications, or custom items to the scorer", async () => {
    await prisma().certification.createMany({
      data: [
        { id: "cert-show", profileId: "first", name: "Visible Cert Alpha", issuer: "Org", onResumes: true },
        { id: "cert-hide", profileId: "first", name: "Hidden Cert Beta", issuer: "Org", onResumes: false },
      ],
    });
    await prisma().publication.createMany({
      data: [
        { id: "pub-show", profileId: "first", citation: "Visible Pub Gamma", onResumes: true },
        { id: "pub-hide", profileId: "first", citation: "Hidden Pub Delta", onResumes: false },
      ],
    });
    await prisma().customSection.create({
      data: {
        id: "cs-1",
        profileId: "first",
        title: "Awards",
        format: "LINES",
        items: {
          create: [
            { id: "ci-show", title: "Visible Award Epsilon", onResumes: true },
            { id: "ci-hide", title: "Hidden Award Zeta", onResumes: false },
          ],
        },
      },
    });
    await changePublicResume({ on: true });

    await readSse(await POST(postRequest({ posting: POSTING }), undefined as never));
    const scorerCall = ai.calls.find((call) => call.json?.name === "posting_factors")!;
    const scorerText = scorerCall.messages.map((m) => m.content).join("\n");
    expect(scorerText).toContain("Visible Cert Alpha");
    expect(scorerText).toContain("Visible Pub Gamma");
    expect(scorerText).toContain("Visible Award Epsilon");
    expect(scorerText).not.toContain("Hidden Cert Beta");
    expect(scorerText).not.toContain("Hidden Pub Delta");
    expect(scorerText).not.toContain("Hidden Award Zeta");
  });

  it("redacts location and links when disabled in Public fields and clears summary when hidden in resumeSections.off", async () => {
    await prisma().profileField.createMany({
      data: [
        { key: "country", value: "Netherlands" },
        { key: "links", value: JSON.stringify([{ label: "GitHub", url: "https://github.com/jane" }]) },
      ],
    });
    await saveProfileSettings("first", {
      resumeSections: { ...DEFAULT_SECTION_LAYOUT, off: ["summary"] },
    });
    await changePublicResume({
      on: true,
      fields: { email: true, phone: false, address: false, location: false, links: false },
    });
    installMockAi({
      summary: "Backend engineer who saved 99% latency using Terraform.",
    });

    const events = await readSse(await POST(postRequest({ posting: POSTING }), undefined as never));
    const result = events.find((e) => e.event === "result")!.data as {
      pdfUrl: string;
      summary: string;
      unverified: Array<{ label: string; facts: string[] }>;
    };
    expect(result.summary).toBe("");
    expect(result.unverified.some((item) => item.label === "Summary")).toBe(false);

    const id = new URL(result.pdfUrl).pathname.split("/").pop()!;
    const rendered = JSON.parse((await text(await GET_PDF(pdfRequest(id), pdfContext(id)))).slice("%PDF TAILORED ".length));
    expect(rendered.basics.city).toBe("");
    expect(rendered.basics.country).toBe("");
    expect(rendered.basics.links).toEqual([]);
  });

  it("skips renderPdf and leaves no blobs when the request aborts before rendering", async () => {
    await changePublicResume({ on: true });
    vi.mocked(renderPdf).mockClear();
    const controller = new AbortController();
    installMockAi({
      onTailor: () => controller.abort(),
    });

    const request = new Request("https://dossier.example/api/public/tailor", {
      method: "POST",
      headers: { host: "dossier.example", "content-type": "application/json" },
      body: JSON.stringify({ posting: POSTING }),
      signal: controller.signal,
    });
    const events = await readSse(await POST(request, undefined as never));
    expect(renderPdf).not.toHaveBeenCalled();
    expect(events.some((e) => e.event === "result")).toBe(false);
    expect(testBlobStore.pathnames("public-tailored/")).toEqual([]);
  });

  it("aligns the saved PDF snapshot language with options.language, then extracted.language, then own.resumeLanguage", async () => {
    await saveProfileSettings("first", { resumeLanguage: "English" });
    await changePublicResume({ on: true });

    // Case 1: docLanguage null -> uses extracted.language ("Dutch")
    await saveSettings({ docLanguage: null });
    installMockAi({ language: "Dutch" });
    let events = await readSse(await POST(postRequest({ posting: POSTING }), undefined as never));
    let id = new URL((events.find((e) => e.event === "result")!.data as { pdfUrl: string }).pdfUrl).pathname.split("/").pop()!;
    let rendered = JSON.parse((await text(await GET_PDF(pdfRequest(id), pdfContext(id)))).slice("%PDF TAILORED ".length));
    expect(rendered.language).toBe("Dutch");

    // Case 2: docLanguage "German" -> overrides extracted.language
    await saveSettings({ docLanguage: "German" });
    installMockAi({ language: "Dutch" });
    events = await readSse(await POST(postRequest({ posting: POSTING }), undefined as never));
    id = new URL((events.find((e) => e.event === "result")!.data as { pdfUrl: string }).pdfUrl).pathname.split("/").pop()!;
    rendered = JSON.parse((await text(await GET_PDF(pdfRequest(id), pdfContext(id)))).slice("%PDF TAILORED ".length));
    expect(rendered.language).toBe("German");

    // Case 3: docLanguage null and extracted.language null -> falls back to own.resumeLanguage ("French")
    await saveSettings({ docLanguage: null });
    await saveProfileSettings("first", { resumeLanguage: "French" });
    installMockAi({ language: null });
    events = await readSse(await POST(postRequest({ posting: POSTING }), undefined as never));
    id = new URL((events.find((e) => e.event === "result")!.data as { pdfUrl: string }).pdfUrl).pathname.split("/").pop()!;
    rendered = JSON.parse((await text(await GET_PDF(pdfRequest(id), pdfContext(id)))).slice("%PDF TAILORED ".length));
    expect(rendered.language).toBe("French");
  });

  it("records a Lead on tailoring with zero Visitor PII and folds same-company same-day requests (#20)", async () => {
    await changePublicResume({ on: true });

    const first = await readSse(
      await POST(
        postRequest(
          { posting: POSTING, email: "visitor@example.com", name: "Visitor Name" },
          { "x-forwarded-for": "203.0.113.42", "user-agent": "SecretBrowser/1.0" },
        ),
        undefined as never,
      ),
    );
    expect(first.some((e) => e.event === "result")).toBe(true);

    const leadsAfterFirst = await prisma().lead.findMany();
    expect(leadsAfterFirst).toHaveLength(1);
    const lead = leadsAfterFirst[0];
    expect(lead.company).toBe("Northwind");
    expect(lead.companyKey).toBe("northwind");
    expect(lead.role).toBe("Senior Backend Engineer");
    expect(lead.title).toBe("Senior Backend Engineer · Northwind");
    expect(lead.postingText).toBe(POSTING);
    expect(lead.extractedWith).toBe("extract-posting@3");
    expect(lead.matchedWith).toBeTruthy();
    expect(lead.match).toBeTruthy();
    expect(lead.requests).toBe(1);
    expect(lead.seenAt).toBeNull();
    expect(lead.applicationId).toBeNull();
    // No IP, email, name, or user-agent anywhere on the saved Lead row.
    const serialized = JSON.stringify(lead);
    expect(serialized).not.toContain("203.0.113.42");
    expect(serialized).not.toContain("visitor@example.com");
    expect(serialized).not.toContain("Visitor Name");
    expect(serialized).not.toContain("SecretBrowser");

    // Second request for the same company on the same day folds into the existing Lead.
    const updatedPosting = "Staff Backend Engineer at Northwind Inc.\n- 5+ years TypeScript";
    const second = await readSse(await POST(postRequest({ posting: updatedPosting }), undefined as never));
    expect(second.some((e) => e.event === "result")).toBe(true);

    const leadsAfterSecond = await prisma().lead.findMany();
    expect(leadsAfterSecond).toHaveLength(1);
    expect(leadsAfterSecond[0].id).toBe(lead.id);
    expect(leadsAfterSecond[0].requests).toBe(2);
    expect(leadsAfterSecond[0].postingText).toBe(updatedPosting);
  });
});

describe("GET /api/public/tailor/[id]: lifecycle & access", () => {
  it("answers 404 once Public resume is turned off, for unknown/invalid ids, or after expiry, and enforces CORS", async () => {
    await changePublicResume({ on: true });
    await saveSettings({ publicOrigins: [ME] });

    const events = await readSse(await POST(postRequest({ posting: POSTING }, { origin: ME }), undefined as never));
    const { pdfUrl } = events.find((e) => e.event === "result")!.data as { pdfUrl: string };
    const id = new URL(pdfUrl).pathname.split("/").pop()!;

    expect((await GET_PDF(pdfRequest(id, { origin: "https://evil.example" }), pdfContext(id))).status).toBe(403);
    expect((await GET_PDF(pdfRequest("not-a-uuid"), pdfContext("not-a-uuid"))).status).toBe(404);
    expect((await GET_PDF(pdfRequest("00000000-0000-4000-8000-000000000000"), pdfContext("00000000-0000-4000-8000-000000000000"))).status).toBe(404);

    // Expire the stored PDF.
    testBlobStore.setUploadedAt(`public-tailored/${id}.pdf`, new Date(Date.now() - TAILORED_PDF_HOLD_MS - 1000));
    expect((await GET_PDF(pdfRequest(id), pdfContext(id))).status).toBe(404);

    // Turning Public resume off makes even a fresh PDF 404.
    const freshEvents = await readSse(await POST(postRequest({ posting: POSTING }, { origin: ME }), undefined as never));
    const freshId = new URL((freshEvents.find((e) => e.event === "result")!.data as { pdfUrl: string }).pdfUrl).pathname.split("/").pop()!;
    expect((await OPTIONS_PDF(pdfRequest(freshId, { origin: ME }, "OPTIONS"), pdfContext(freshId))).status).toBe(204);
    await changePublicResume({ on: false });
    expect((await GET_PDF(pdfRequest(freshId), pdfContext(freshId))).status).toBe(404);
  });
});

describe("POST /api/public/tailor: monthly Visitor budget (#18)", () => {
  it("records every AI call (extract, score, tailor) into VisitorUsage and leaves Owner AiUsage empty", async () => {
    await changePublicResume({ on: true });

    const events = await readSse(await POST(postRequest({ posting: POSTING }), undefined as never));
    expect(events.some((e) => e.event === "result")).toBe(true);

    const rows = await prisma().visitorUsage.findMany();
    expect(rows.map((r) => r.task).sort()).toEqual(["extract-posting", "score-posting", "tailor-resume"]);
    expect(rows.every((r) => r.month === budgetMonth() && r.costMicroUsd > 0)).toBe(true);
    expect(await prisma().aiUsage.count()).toBe(0);
  });

  it("ignores Owner AiUsage when checking the monthly Visitor budget", async () => {
    await changePublicResume({ on: true });
    await prisma().aiUsage.create({
      data: {
        task: "tailor-resume",
        provider: "OPENAI",
        model: "gpt-4o",
        inputTokens: 10_000_000,
        outputTokens: 5_000_000,
      },
    });

    const response = await POST(postRequest({ posting: POSTING }), undefined as never);
    expect(response.status).toBe(200);
    const events = await readSse(response);
    expect(events.some((e) => e.event === "result")).toBe(true);
    expect(ai.calls.length).toBeGreaterThan(0);
  });

  it("answers 503 paused with Latest resume URL and resetsAt without calling AI when the budget is spent", async () => {
    await changePublicResume({ on: true });
    await saveSettings({ publicOrigins: [ME], visitorBudgetUsd: 5 });
    const now = new Date("2026-12-18T10:00:00.000Z");
    vi.useFakeTimers({ now, toFake: ["Date"] });

    await prisma().visitorUsage.create({
      data: {
        month: "2026-12",
        task: "tailor-resume",
        provider: "OPENAI",
        model: "gpt-4o",
        inputTokens: 1_000_000,
        outputTokens: 250_000,
        costMicroUsd: 5_000_000,
      },
    });

    const response = await POST(postRequest({ posting: POSTING }, { origin: ME }), undefined as never);
    expect(response.status).toBe(503);
    expect(response.headers.get("access-control-allow-origin")).toBe(ME);
    expect(await response.json()).toEqual({
      paused: true,
      kind: "paused",
      error: "Tailoring is paused while this month's Visitor budget resets. You can still download the Latest resume.",
      latestResumeUrl: "https://dossier.example/api/public/resume",
      resetsAt: nextMonthReset(now).toISOString(),
    });
    expect(ai.calls).toHaveLength(0);
  });

  it("answers 503 paused immediately when visitorBudgetUsd is 0", async () => {
    await changePublicResume({ on: true });
    await saveSettings({ visitorBudgetUsd: 0 });
    const now = new Date("2026-12-18T10:00:00.000Z");
    vi.useFakeTimers({ now, toFake: ["Date"] });

    const response = await POST(postRequest({ posting: POSTING }), undefined as never);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      paused: true,
      kind: "paused",
      error: "Tailoring is paused while this month's Visitor budget resets. You can still download the Latest resume.",
      latestResumeUrl: "https://dossier.example/api/public/resume",
      resetsAt: "2027-01-01T00:00:00.000Z",
    });
    expect(ai.calls).toHaveLength(0);
    expect(await prisma().visitorRateLimit.count()).toBe(0);
  });

  it("allows tailoring again once the UTC month resets", async () => {
    await changePublicResume({ on: true });
    await saveSettings({ visitorBudgetUsd: 5 });

    await prisma().visitorUsage.create({
      data: {
        month: "2026-12",
        task: "tailor-resume",
        provider: "OPENAI",
        model: "gpt-4o",
        inputTokens: 1_000_000,
        outputTokens: 250_000,
        costMicroUsd: 5_000_000,
      },
    });

    vi.useFakeTimers({ now: new Date("2026-12-31T23:59:00.000Z"), toFake: ["Date"] });
    expect((await POST(postRequest({ posting: POSTING }), undefined as never)).status).toBe(503);
    expect(ai.calls).toHaveLength(0);

    vi.setSystemTime(new Date("2027-01-01T00:01:00.000Z"));
    const response = await POST(postRequest({ posting: POSTING }), undefined as never);
    expect(response.status).toBe(200);
    const events = await readSse(response);
    expect(events.some((e) => e.event === "result")).toBe(true);
    expect(await prisma().visitorUsage.count({ where: { month: "2027-01" } })).toBe(3);
  });
});

describe("GET /api/public/tailor/[id]: framing (#21)", () => {
  it("may be framed by this deployment and by exactly the Allowed sites, and by no other", async () => {
    await changePublicResume({ on: true });
    await saveSettings({ publicOrigins: [ME, "http://localhost:4000"] });
    const events = await readSse(await POST(postRequest({ posting: POSTING }, { origin: ME }), undefined as never));
    const id = new URL((events.find((e) => e.event === "result")!.data as { pdfUrl: string }).pdfUrl).pathname.split("/").pop()!;

    const response = await GET_PDF(pdfRequest(id), pdfContext(id));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toBe("frame-ancestors 'self' https://me.example http://localhost:4000");
    expect(response.headers.get("x-frame-options")).toBeNull();

    await saveSettings({ publicOrigins: [] });
    expect((await GET_PDF(pdfRequest(id), pdfContext(id))).headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
  });
});

