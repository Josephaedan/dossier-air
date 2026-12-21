import { AiError } from "@/lib/ai/errors";
import { MAX_POSTING_CHARACTERS } from "@/lib/ai/tasks/prompt-parts";
import { clientIp } from "@/lib/auth/client-ip";
import { publicOrigin } from "@/lib/google/origin";
import { logServerError } from "@/lib/log";
import { messages } from "@/lib/messages";
import { prisma } from "@/lib/prisma";
import { publicApi } from "@/lib/public-resume/api";
import { verifyVisitorBot } from "@/lib/public-resume/bot-check";
import { loadVisitorBudgetStatus } from "@/lib/public-resume/budget-data";
import {
  extractPostingFromFile,
  normalizedMime,
  POSTING_FILE_MESSAGES,
  POSTING_UPLOAD_MAX_BYTES,
} from "@/lib/public-resume/posting-file";
import { consumeTailorRateLimit, formatRetryMessage } from "@/lib/public-resume/rate-limit";
import {
  formatSseEvent,
  POSTING_TOO_LARGE_MESSAGE,
  tailorPublicResume,
  tailorRequestSchema,
} from "@/lib/public-resume/tailor";
import { loadSettings } from "@/lib/settings-data";

// Public Tailored resume endpoint (#16, #17, #18, #19, ADR-0009, ADR-0010):
// accepts pasted posting text (JSON or multipart `posting`) or an uploaded PDF,
// Word (.docx), or text file (multipart `file`). Checks Vercel BotID, posting
// size, the monthly Visitor budget, and hashed per-address rate limits before
// streaming progress events (reading, matching, writing, rendering) as SSE,
// ending with Match notes (requirements met and gaps) and a link to the PDF.
// Never writes a cover letter and never fetches posting URLs.

const MAX_BODY_BYTES = 256 * 1024;
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const INVALID_JSON_MESSAGE = 'Send the job posting as JSON: { "posting": "..." }.';
const MISSING_POSTING_MESSAGE = "Upload a PDF, Word (.docx), or plain text file, or paste a job posting.";
const PAUSED_MESSAGE = "Tailoring is paused while this month's Visitor budget resets. You can still download the Latest resume.";

type PostingInput = { ok: true; posting: string } | { ok: false; response: Response };

const failure = (body: Record<string, unknown>, status: number): PostingInput => ({
  ok: false,
  response: Response.json(body, { status }),
});

const tooLarge = (): PostingInput => failure({ error: POSTING_TOO_LARGE_MESSAGE, kind: "too-large" }, 400);

function parsePostingBody(body: unknown): PostingInput {
  if (
    body !== null &&
    typeof body === "object" &&
    "posting" in body &&
    typeof body.posting === "string" &&
    body.posting.length > MAX_POSTING_CHARACTERS
  ) {
    return tooLarge();
  }
  const parsed = tailorRequestSchema.safeParse(body);
  if (!parsed.success) {
    return failure({ error: parsed.error.issues[0]?.message ?? messages.invalidInput }, 400);
  }
  return { ok: true, posting: parsed.data.posting };
}

async function readUploadedPosting(request: Request): Promise<PostingInput> {
  if (Number(request.headers.get("content-length") ?? 0) > POSTING_UPLOAD_MAX_BYTES + MULTIPART_OVERHEAD_BYTES) {
    return failure({ error: POSTING_FILE_MESSAGES.tooBig }, 413);
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return failure({ error: MISSING_POSTING_MESSAGE }, 400);
  }
  const file = form.get("file");
  const isEmptyUnselectedFile =
    file === "" ||
    (file instanceof Blob && file.size === 0 && (!(file instanceof File) || file.name === ""));
  if (file !== null && !isEmptyUnselectedFile) {
    if (!(file instanceof Blob)) {
      return failure({ error: POSTING_FILE_MESSAGES.wrongType }, 400);
    }
    if (file.size > POSTING_UPLOAD_MAX_BYTES) {
      return failure({ error: POSTING_FILE_MESSAGES.tooBig }, 413);
    }
    const filename = "name" in file && typeof file.name === "string" ? file.name : undefined;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const extracted = await extractPostingFromFile(bytes, { filename, mimeType: file.type || undefined });
    if (!extracted.ok) {
      return failure({ error: extracted.error, ...(extracted.kind ? { kind: extracted.kind } : {}) }, extracted.status);
    }
    return { ok: true, posting: extracted.text };
  }
  const posting = form.get("posting");
  if (typeof posting === "string") {
    return parsePostingBody({ posting });
  }
  return failure({ error: MISSING_POSTING_MESSAGE }, 400);
}

async function readJsonPosting(request: Request): Promise<PostingInput> {
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return tooLarge();
  }
  let body: unknown;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
      return tooLarge();
    }
    body = JSON.parse(raw);
  } catch {
    return failure({ error: INVALID_JSON_MESSAGE }, 400);
  }
  return parsePostingBody(body);
}

const handle = publicApi(
  async (request) => {
    // 1. Bot check before reading the body, counting rate limits, or calling AI.
    const botCheck = await verifyVisitorBot();
    if (!botCheck.ok) {
      return Response.json({ error: botCheck.error, kind: "bot" }, { status: 403 });
    }

    // 2. Read and size-check the posting (pasted JSON or an uploaded file)
    // before rate limits and AI calls.
    const input =
      normalizedMime(request.headers.get("content-type")) === "multipart/form-data"
        ? await readUploadedPosting(request)
        : await readJsonPosting(request);
    if (!input.ok) return input.response;

    // 3. Monthly Visitor budget: a paused install answers before counting the
    // Visitor's rate limit.
    const now = new Date();
    const origin = publicOrigin(request);
    const settings = await loadSettings();
    const budget = await loadVisitorBudgetStatus(settings.visitorBudgetUsd, now);
    if (budget.paused) {
      return Response.json(
        {
          paused: true,
          kind: "paused",
          error: PAUSED_MESSAGE,
          latestResumeUrl: `${origin}/api/public/resume`,
          resetsAt: budget.resetsAt,
        },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }

    // 4. Per-address hashed rate limit (3/hour, 10/day) before any AI call.
    const limit = await consumeTailorRateLimit(prisma, clientIp(request.headers));
    if (!limit.allowed) {
      return Response.json(
        {
          error: formatRetryMessage(limit.retryAfterSeconds),
          kind: "rate-limit",
          retryAfterSeconds: limit.retryAfterSeconds,
        },
        {
          status: 429,
          headers: {
            "retry-after": String(limit.retryAfterSeconds),
            "access-control-expose-headers": "Retry-After",
          },
        },
      );
    }

    // 5. SSE tailoring stream.
    const { posting } = input;
    const encoder = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        const send = (event: string, data: unknown) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(formatSseEvent(event, data)));
          } catch {
            closed = true;
          }
        };
        try {
          const result = await tailorPublicResume({
            posting,
            origin,
            signal: request.signal,
            now,
            onProgress: (progress) => send("progress", progress),
          });
          send("result", result);
        } catch (error) {
          if (error instanceof AiError) {
            send("error", { error: error.message, kind: error.kind });
          } else if (!request.signal.aborted) {
            logServerError("POST /api/public/tailor", error);
            send("error", { error: messages.unexpected, kind: "unexpected" });
          }
        } finally {
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // The client already disconnected.
            }
          }
        }
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        "x-accel-buffering": "no",
      },
    });
  },
  { methods: ["POST"] },
);

export const POST = handle;
export const OPTIONS = handle;
