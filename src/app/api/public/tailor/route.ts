import { AiError } from "@/lib/ai/errors";
import { MAX_POSTING_CHARACTERS } from "@/lib/ai/tasks/prompt-parts";
import { clientIp } from "@/lib/auth/client-ip";
import { publicOrigin } from "@/lib/google/origin";
import { logServerError } from "@/lib/log";
import { messages } from "@/lib/messages";
import { prisma } from "@/lib/prisma";
import { publicApi } from "@/lib/public-resume/api";
import { verifyVisitorBot } from "@/lib/public-resume/bot-check";
import { consumeTailorRateLimit, formatRetryMessage } from "@/lib/public-resume/rate-limit";
import { formatSseEvent, tailorPublicResume, tailorRequestSchema } from "@/lib/public-resume/tailor";

// Public Tailored resume endpoint (#16, #17, ADR-0009, ADR-0010): checks
// Vercel BotID, posting size, and hashed per-address rate limits before
// streaming progress events (reading, matching, writing, rendering) as SSE and
// ending with Match notes and a link to the PDF. Never writes a cover letter
// and never fetches posting URLs.

const MAX_BODY_BYTES = 256 * 1024;
const TOO_LARGE_MESSAGE = `Keep the job posting under ${MAX_POSTING_CHARACTERS.toLocaleString("en-US")} characters.`;

const tooLargeResponse = () =>
  Response.json({ error: TOO_LARGE_MESSAGE, kind: "too-large" }, { status: 400 });

const handle = publicApi(
  async (request) => {
    // 1. Bot check before reading the body, counting rate limits, or calling AI.
    const botCheck = await verifyVisitorBot(request);
    if (!botCheck.ok) {
      return Response.json({ error: botCheck.error, kind: "bot" }, { status: 403 });
    }

    // 2. Posting size guard before rate limits and AI calls.
    const contentLength = Number(request.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      return tooLargeResponse();
    }

    let raw: string;
    try {
      raw = await request.text();
    } catch {
      return Response.json({ error: 'Send the job posting as JSON: { "posting": "..." }.' }, { status: 400 });
    }
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
      return tooLargeResponse();
    }

    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return Response.json({ error: 'Send the job posting as JSON: { "posting": "..." }.' }, { status: 400 });
    }

    if (
      body !== null &&
      typeof body === "object" &&
      "posting" in body &&
      typeof body.posting === "string" &&
      body.posting.length > MAX_POSTING_CHARACTERS
    ) {
      return tooLargeResponse();
    }

    const parsed = tailorRequestSchema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (issue?.code === "too_big") return tooLargeResponse();
      return Response.json({ error: issue?.message ?? messages.invalidInput }, { status: 400 });
    }

    // 3. Per-address hashed rate limit (3/hour, 10/day) before any AI call.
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

    // 4. Existing SSE tailoring stream.
    const { posting } = parsed.data;
    const origin = publicOrigin(request);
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
