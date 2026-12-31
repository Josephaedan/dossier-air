import { describe, expect, it, vi } from "vitest";

import { checkLatestResume, checkTailoring, SAMPLE_POSTING } from "./smoke-visitor";

const origin = "https://dossier.example.com";
const pdf = () => new Response("%PDF-1.7\n...", { headers: { "content-type": "application/pdf" } });
const json = (body: unknown, status: number, headers: Record<string, string> = {}) => Response.json(body, { status, headers });
/** Answers each request in turn; a request too many fails the test. */
const answers = (...responses: Response[]) =>
  vi.fn<typeof fetch>(async () => responses.shift() ?? Promise.reject(new Error("Unexpected request.")));

/** A stream that arrives in the given pieces, wherever they're cut. */
const stream = (...pieces: string[]) =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const piece of pieces) controller.enqueue(new TextEncoder().encode(piece));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream; charset=utf-8" } },
  );

describe("checkLatestResume", () => {
  it("passes when the Latest resume is a PDF", async () => {
    const fetch = answers(pdf());
    await expect(checkLatestResume(origin, { fetch })).resolves.toEqual({ status: "passed" });
    expect(fetch.mock.calls[0][0]).toBe(`${origin}/api/public/resume`);
  });

  it("is off when the Public resume is", async () => {
    await expect(checkLatestResume(origin, { fetch: answers(new Response(null, { status: 404 })) })).resolves.toEqual({ status: "off" });
  });

  it("waits as long as it's told while the resume is being prepared, then asks again", async () => {
    const sleep = vi.fn(async () => {});
    const fetch = answers(json({ error: "The resume is being prepared." }, 503, { "retry-after": "10" }), pdf());
    await expect(checkLatestResume(origin, { fetch, sleep })).resolves.toEqual({ status: "passed" });
    expect(sleep).toHaveBeenCalledExactlyOnceWith(10_000);
  });

  it("gives up after two minutes of preparing", async () => {
    let waited = 0;
    const sleep = async (ms: number) => void (waited += ms);
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json({ error: "The resume is being prepared." }, 503, { "retry-after": "10" }));
    const outcome = await checkLatestResume(origin, { fetch, sleep });
    expect(outcome).toEqual({ status: "failed", reason: expect.stringMatching(/two minutes/) });
    expect(waited).toBe(120_000);
  });

  it("fails on anything else, naming the status, or that it's no PDF", async () => {
    await expect(checkLatestResume(origin, { fetch: answers(new Response("", { status: 500 })) })).resolves.toEqual({ status: "failed", reason: expect.stringMatching(/500/) });
    await expect(checkLatestResume(origin, { fetch: answers(new Response("<html>")) })).resolves.toEqual({ status: "failed", reason: expect.stringMatching(/isn't a PDF/) });
  });
});

describe("checkTailoring", () => {
  const pdfUrl = `${origin}/api/public/tailor/abc`;
  const progress = 'event: progress\ndata: {"step":"reading"}\n\n';
  const result = `event: result\ndata: ${JSON.stringify({ pdfUrl })}\n\n`;

  it("sends the sample posting, reads the stream to its result and downloads the PDF", async () => {
    const whole = progress + result;
    // Cut in the middle of an event, as a network may.
    const fetch = answers(stream(whole.slice(0, 60), whole.slice(60)), pdf());
    await expect(checkTailoring(origin, { fetch })).resolves.toEqual({ status: "passed" });
    const [address, init] = fetch.mock.calls[0];
    expect(address).toBe(`${origin}/api/public/tailor`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ posting: SAMPLE_POSTING });
    expect(fetch.mock.calls[1][0]).toBe(pdfUrl);
  });

  it("is off when the Public resume is", async () => {
    await expect(checkTailoring(origin, { fetch: answers(new Response(null, { status: 404 })) })).resolves.toEqual({ status: "off" });
  });

  it("fails with the app's own reason when the budget is used up or the limit is reached", async () => {
    for (const status of [503, 429]) {
      const outcome = await checkTailoring(origin, { fetch: answers(json({ error: "Tailoring is paused." }, status)) });
      expect(outcome).toEqual({ status: "failed", reason: expect.stringContaining("Tailoring is paused.") });
    }
  });

  it("fails with the reason the stream gives", async () => {
    const fetch = answers(stream(progress, 'event: error\ndata: {"error":"The AI provider refused the key.","kind":"auth"}\n\n'));
    await expect(checkTailoring(origin, { fetch })).resolves.toEqual({ status: "failed", reason: expect.stringContaining("The AI provider refused the key.") });
  });

  it("fails when the stream ends without a result, as when the function is cut off", async () => {
    await expect(checkTailoring(origin, { fetch: answers(stream(progress)) })).resolves.toEqual({ status: "failed", reason: expect.stringMatching(/without a result/) });
  });

  it("fails when what it links to isn't a PDF", async () => {
    await expect(checkTailoring(origin, { fetch: answers(stream(result), new Response("", { status: 404 })) })).resolves.toEqual({ status: "failed", reason: expect.stringMatching(/404/) });
    await expect(checkTailoring(origin, { fetch: answers(stream(result), new Response("<html>")) })).resolves.toEqual({ status: "failed", reason: expect.stringMatching(/isn't a PDF/) });
  });
});
