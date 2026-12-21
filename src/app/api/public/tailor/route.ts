import { AiError } from "@/lib/ai/errors";
import { publicOrigin } from "@/lib/google/origin";
import { logServerError } from "@/lib/log";
import { messages } from "@/lib/messages";
import { publicApi } from "@/lib/public-resume/api";
import { formatSseEvent, tailorPublicResume, tailorRequestSchema } from "@/lib/public-resume/tailor";

// Public Tailored resume endpoint (#16, ADR-0009): accepts pasted posting text,
// streams progress events (reading, matching, writing, rendering) as SSE, and
// ends with Match notes (requirements met and gaps) and a link to the PDF.
// Never writes a cover letter and never fetches posting URLs.

const handle = publicApi(
  async (request) => {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: 'Send the job posting as JSON: { "posting": "..." }.' }, { status: 400 });
    }
    const parsed = tailorRequestSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: parsed.error.issues[0]?.message ?? messages.invalidInput }, { status: 400 });
    }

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
