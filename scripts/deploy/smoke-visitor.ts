import { isPdf } from "./smoke";

// The smoke test's Visitor steps (scripts/smoke-test.ts, #92): the parts of the
// Public resume that only a live deployment can prove. Plain requests with no
// session, as a Visitor's browser or a link would make.

/** What a step found; "off" while the Public resume is, which answers a bare 404. */
export type VisitorOutcome = { status: "passed" } | { status: "off" } | { status: "failed"; reason: string };

type Options = { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> };

/** How long the Latest resume may take to be prepared. */
const PREPARING_LIMIT_MS = 120_000;
const DEFAULT_RETRY_MS = 10_000;

/** A made-up posting: long enough to tailor to, and naming no real employer. */
export const SAMPLE_POSTING = `Software Engineer at Example Company (a Dossier Air smoke test, not a real job)

We're looking for an engineer to build and run web applications with a small team.

Requirements:
- Experience building web applications with TypeScript
- Experience with SQL databases
- Clear written communication`;

const failed = (reason: string): VisitorOutcome => ({ status: "failed", reason });
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The reason the app gave, or its status when it gave none. */
async function refusal(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" ? body.error : `It answered ${response.status}.`;
}

async function pdfOutcome(response: Response, what: string): Promise<VisitorOutcome> {
  if (!response.ok) return failed(`${what} answered ${response.status}.`);
  return isPdf(new Uint8Array(await response.arrayBuffer())) ? { status: "passed" } : failed(`${what} isn't a PDF.`);
}

/** Downloads the Latest resume, waiting while the app says it's being prepared. */
export async function checkLatestResume(origin: string, { fetch: request = fetch, sleep = pause }: Options = {}): Promise<VisitorOutcome> {
  let waited = 0;
  for (;;) {
    const response = await request(`${origin}/api/public/resume`);
    if (response.status === 404) return { status: "off" };
    if (response.status !== 503) return pdfOutcome(response, "The Latest resume");
    if (waited >= PREPARING_LIMIT_MS) return failed("The Latest resume was still being prepared after two minutes. Check the function logs for its render.");
    const asked = Number(response.headers.get("retry-after")) * 1000 || DEFAULT_RETRY_MS;
    const wait = Math.min(asked, PREPARING_LIMIT_MS - waited);
    await sleep(wait);
    waited += wait;
  }
}

/** The stream's last word: its `result` or `error` event, or null when it ended without either. */
function finalEvent(stream: string): { event: "result" | "error"; data: { pdfUrl?: string; error?: string } } | null {
  for (const block of stream.split("\n\n")) {
    const [, event, data] = /^event: (result|error)\ndata: (.+)$/.exec(block) ?? [];
    if (event === "result" || event === "error") return { event, data: JSON.parse(data) as { pdfUrl?: string; error?: string } };
  }
  return null;
}

/** Tailors the resume to the sample posting, and downloads the PDF it ends with. */
export async function checkTailoring(origin: string, { fetch: request = fetch }: Options = {}): Promise<VisitorOutcome> {
  const response = await request(`${origin}/api/public/tailor`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ posting: SAMPLE_POSTING }),
  });
  if (response.status === 404) return { status: "off" };
  if (!response.ok) return failed(`Tailoring was refused: ${await refusal(response)}`);

  const final = finalEvent(await response.text());
  if (!final) return failed("Tailoring ended without a result. The function may have been cut off; check its logs.");
  if (final.event === "error" || !final.data.pdfUrl) return failed(`Tailoring failed: ${final.data.error ?? "it gave no PDF."}`);
  return pdfOutcome(await request(final.data.pdfUrl), "The tailored resume");
}
