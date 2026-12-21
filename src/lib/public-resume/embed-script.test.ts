// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildEmbedScript, PRIVACY_NOTICE } from "./embed-script";

const API_ORIGIN = "https://dossier.example";

function makeChunkedSseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index]));
        index += 1;
      } else {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    status,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

function makeTextSseFallbackResponse(text: string): Response {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "text/event-stream; charset=utf-8" }),
    body: null,
    text: async () => text,
    json: async () => {
      throw new Error("not json");
    },
  } as unknown as Response;
}

function mountEmbed({
  scriptSrc = `${API_ORIGIN}/api/public/embed.js`,
  fallbackOrigin = "https://fallback.example",
  dataTarget,
}: {
  scriptSrc?: string | null;
  fallbackOrigin?: string;
  dataTarget?: string;
} = {}): { host: HTMLElement; shadow: ShadowRoot; script: HTMLScriptElement } {
  const script = document.createElement("script");
  if (scriptSrc) script.src = scriptSrc;
  if (dataTarget) script.setAttribute("data-target", dataTarget);
  document.body.appendChild(script);

  const code = buildEmbedScript(fallbackOrigin);
  // Execute with document.currentScript stubbed to the mounted script element.
  const previousDescriptor = Object.getOwnPropertyDescriptor(document, "currentScript");
  Object.defineProperty(document, "currentScript", { configurable: true, get: () => script });
  try {
    new Function(code)();
  } finally {
    if (previousDescriptor) {
      Object.defineProperty(document, "currentScript", previousDescriptor);
    } else {
      delete (document as unknown as Record<string, unknown>).currentScript;
    }
  }

  const host = dataTarget
    ? (document.querySelector(dataTarget) as HTMLElement)
    : (script.nextElementSibling as HTMLElement);
  if (!host?.shadowRoot) {
    throw new Error("Embed did not attach a ShadowRoot");
  }
  return { host, shadow: host.shadowRoot, script };
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  textarea.value = value;
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function selectFile(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function waitFor<T>(fn: () => T, timeoutMs = 2000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const value = fn();
      if (value) return value;
    } catch {
      // retry until timeout
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return fn();
}

beforeEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as unknown as { __xss?: boolean }).__xss;
});

describe("buildEmbedScript", () => {
  it("escapes </script> and line separators when embedding fallbackOrigin", () => {
    const script = buildEmbedScript("https://evil.example/</script><script>alert(1)\u2028\u2029");
    expect(script).not.toContain("</script>");
    expect(script).not.toContain("\u2028");
    expect(script).not.toContain("\u2029");
    expect(script).toContain("\\u003c/script>");
    expect(() => new Function(script)).not.toThrow();
  });

  it("mounts right after the script tag with Latest resume link, form, upload, character count, and privacy notice", () => {
    const { host, shadow } = mountEmbed();
    expect(host.className).toBe("dossier-air-embed");

    const latestLink = shadow.querySelector("a") as HTMLAnchorElement;
    expect(latestLink).not.toBeNull();
    expect(latestLink.href).toBe(`${API_ORIGIN}/api/public/resume`);
    expect(latestLink.target).toBe("_blank");
    expect(latestLink.rel).toContain("noopener");
    expect(latestLink.textContent).toMatch(/latest resume/i);

    const textarea = shadow.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    expect(shadow.textContent).toContain("0 / 20,000");

    setTextareaValue(textarea, "Senior engineer");
    expect(shadow.textContent).toContain("15 / 20,000");

    const fileInput = shadow.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();
    expect(fileInput.accept).toBe(".pdf,.docx,.txt,.md");

    expect(shadow.textContent).toContain(PRIVACY_NOTICE);
  });

  it("mounts into the element specified by data-target and stays idempotent on re-run", () => {
    const target = document.createElement("section");
    target.id = "resume-slot";
    document.body.appendChild(target);

    const first = mountEmbed({ dataTarget: "#resume-slot" });
    expect(first.host).toBe(target);
    expect(first.shadow.querySelectorAll("form")).toHaveLength(1);

    const second = mountEmbed({ dataTarget: "#resume-slot" });
    expect(second.host).toBe(target);
    expect(second.shadow.querySelectorAll("form")).toHaveLength(1);
  });

  it("falls back to fallbackOrigin when document.currentScript has no src", () => {
    const { shadow } = mountEmbed({ scriptSrc: null, fallbackOrigin: "https://fallback.example/" });
    const latestLink = shadow.querySelector("a") as HTMLAnchorElement;
    expect(latestLink.href).toBe("https://fallback.example/api/public/resume");
  });

  it("posts JSON { posting }, streams chunked SSE progress, and renders Match notes, summary, unverified notes, and PDF download", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(url).toBe(`${API_ORIGIN}/api/public/tailor`);
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
      expect(JSON.parse(String(init?.body))).toEqual({ posting: "Staff Engineer at Acme" });

      return makeChunkedSseResponse([
        'event: progress\ndata: {"step":"reading","label":"Read',
        'ing the posting"}\n\n',
        'event: progress\ndata: {"step":"matching","label":"Matching against profile"}\n\n',
        'event: result\ndata: {"pdfUrl":"https://dossier.example/api/public/tailor/abc-123",',
        '"matchNotes":{"band":"Strong fit","hit":2,"total":3,"met":[{"requirement":"TypeScript","note":"5 years","mustHave":true},{"requirement":"Postgres","note":null}],"gaps":[{"requirement":"Kubernetes","note":"Not listed","mustHave":false}]},',
        '"headline":"Backend Engineer","summary":"Tailored summary for Acme.","unverified":[{"label":"Summary","facts":["5 years"]}]}\n\n',
      ]);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { shadow } = mountEmbed();
    const textarea = shadow.querySelector("textarea") as HTMLTextAreaElement;
    const form = shadow.querySelector("form") as HTMLFormElement;

    setTextareaValue(textarea, "Staff Engineer at Acme");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await waitFor(() => expect(shadow.textContent).toContain("Download tailored resume (PDF)"));
    expect(shadow.textContent).toContain("Strong fit");
    expect(shadow.textContent).toContain("2 / 3");
    expect(shadow.textContent).toContain("TypeScript");
    expect(shadow.textContent).toContain("5 years");
    expect(shadow.textContent).toContain("Postgres");
    expect(shadow.textContent).toContain("Kubernetes");
    expect(shadow.textContent).toContain("Not listed");
    expect(shadow.textContent).toContain("Tailored summary for Acme.");
    expect(shadow.textContent).toContain("5 years");

    const pdfLink = [...shadow.querySelectorAll("a")].find((a) => /Download tailored resume/i.test(a.textContent ?? ""))!;
    expect(pdfLink.href).toBe("https://dossier.example/api/public/tailor/abc-123");
    expect(pdfLink.target).toBe("_blank");
    expect(pdfLink.rel).toContain("noopener");
  });

  it("shows live progress step while SSE stream is still open", async () => {
    let closeStream!: () => void;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('event: progress\ndata: {"step":"matching","label":"Matching against profile"}\n\n'));
        closeStream = () => controller.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })));

    const { shadow } = mountEmbed();
    setTextareaValue(shadow.querySelector("textarea") as HTMLTextAreaElement, "Role text");
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await waitFor(() => expect(shadow.textContent).toContain("Matching against profile"));
    expect((shadow.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);
    closeStream();
    await waitFor(() => expect((shadow.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(false));
    expect(shadow.textContent).toMatch(/ended before finishing|connection closed|unexpectedly/i);
  });

  it("shows an error instead of staying on progress when a 200 response is not text/event-stream", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>login page</html>", { status: 200, headers: { "content-type": "text/html" } })),
    );

    const { shadow } = mountEmbed();
    setTextareaValue(shadow.querySelector("textarea") as HTMLTextAreaElement, "Role text");
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await waitFor(() => expect(shadow.querySelector('[role="alert"]')).not.toBeNull());
    expect(shadow.textContent).toMatch(/unexpected response|stream/i);
    expect(shadow.querySelector(".da-spinner")).toBeNull();
  });

  it("mounts into document.body when the script tag is placed in document.head", () => {
    const script = document.createElement("script");
    script.src = `${API_ORIGIN}/api/public/embed.js`;
    document.head.appendChild(script);

    const code = buildEmbedScript("https://fallback.example");
    const previousDescriptor = Object.getOwnPropertyDescriptor(document, "currentScript");
    Object.defineProperty(document, "currentScript", { configurable: true, get: () => script });
    try {
      new Function(code)();
    } finally {
      if (previousDescriptor) {
        Object.defineProperty(document, "currentScript", previousDescriptor);
      } else {
        delete (document as unknown as Record<string, unknown>).currentScript;
      }
    }

    expect(document.head.querySelector(".dossier-air-embed")).toBeNull();
    const host = document.body.querySelector(".dossier-air-embed") as HTMLElement;
    expect(host).not.toBeNull();
    expect(host.shadowRoot?.querySelector("form")).not.toBeNull();
    script.remove();
  });

  it("waits for DOMContentLoaded when the script is in head and document.body is not ready yet", () => {
    const script = document.createElement("script");
    script.src = `${API_ORIGIN}/api/public/embed.js`;
    document.head.appendChild(script);

    const realBody = document.body;
    const prevBody = Object.getOwnPropertyDescriptor(document, "body");
    Object.defineProperty(document, "body", { configurable: true, get: () => null });

    const code = buildEmbedScript("https://fallback.example");
    const prevScript = Object.getOwnPropertyDescriptor(document, "currentScript");
    Object.defineProperty(document, "currentScript", { configurable: true, get: () => script });
    try {
      new Function(code)();
    } finally {
      if (prevScript) Object.defineProperty(document, "currentScript", prevScript);
      else delete (document as unknown as Record<string, unknown>).currentScript;
      if (prevBody) Object.defineProperty(document, "body", prevBody);
      else delete (document as unknown as Record<string, unknown>).body;
    }

    expect(realBody.querySelector(".dossier-air-embed")).toBeNull();
    document.dispatchEvent(new Event("DOMContentLoaded"));
    const host = realBody.querySelector(".dossier-air-embed") as HTMLElement;
    expect(host).not.toBeNull();
    expect(host.shadowRoot?.querySelector("form")).not.toBeNull();
    script.remove();
  });

  it("falls back to response.text() when response.body.getReader is unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        makeTextSseFallbackResponse(
          'event: result\ndata: {"pdfUrl":"https://dossier.example/api/public/tailor/fallback-1","matchNotes":{"band":"Good fit","hit":1,"total":2,"met":[{"requirement":"Node.js","note":null}],"gaps":[{"requirement":"Go","note":null}]},"headline":"Engineer","summary":"","unverified":[]}\n\n',
        ),
      ),
    );

    const { shadow } = mountEmbed();
    setTextareaValue(shadow.querySelector("textarea") as HTMLTextAreaElement, "Node role");
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await waitFor(() => expect(shadow.textContent).toContain("Good fit"));
    expect(shadow.textContent).toContain("Node.js");
    expect(shadow.textContent).toContain("Go");
  });

  it("uploads a file as FormData with field name 'file' and supports removing the selected file", async () => {
    const captured: { body?: BodyInit | null; contentType: string | null } = { contentType: null };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        captured.body = init?.body;
        captured.contentType = init?.headers ? new Headers(init.headers).get("content-type") : null;
        return makeChunkedSseResponse([
          'event: result\ndata: {"pdfUrl":"https://dossier.example/api/public/tailor/file-1","matchNotes":{"band":"Not checked yet","hit":0,"total":0,"met":[],"gaps":[]},"headline":"","summary":"Done.","unverified":[]}\n\n',
        ]);
      }),
    );

    const { shadow } = mountEmbed();
    const fileInput = shadow.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["Senior TS dev"], "posting.pdf", { type: "application/pdf" });
    selectFile(fileInput, file);

    expect(shadow.textContent).toContain("posting.pdf");
    const textarea = shadow.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(true);
    expect(shadow.textContent).toMatch(/uploaded file will be used/i);
    const removeButton = [...shadow.querySelectorAll("button")].find((btn) => btn.textContent?.trim() === "Remove")!;
    expect(removeButton).toBeDefined();

    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => expect(shadow.textContent).toContain("Done."));

    expect(captured.body).toBeInstanceOf(FormData);
    expect((captured.body as FormData).get("file")).toBe(file);
    expect(captured.contentType).toBeNull();
    expect(textarea.disabled).toBe(true);

    removeButton.click();
    expect(shadow.textContent).not.toContain("posting.pdf");
    expect(textarea.disabled).toBe(false);
  });

  it("validates empty submit without calling fetch", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { shadow } = mountEmbed();
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(shadow.textContent).toMatch(/paste a job posting or upload a file/i);
  });

  it("renders paused state on 503 with reset info and prominent Latest resume link", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            paused: true,
            kind: "paused",
            error: "The monthly visitor budget has been reached.",
            latestResumeUrl: "https://cdn.example/latest.pdf",
            resetsAt: "2027-01-01T00:00:00.000Z",
          }),
          { status: 503, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    const { shadow } = mountEmbed();
    setTextareaValue(shadow.querySelector("textarea") as HTMLTextAreaElement, "Role text");
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await waitFor(() => expect(shadow.textContent).toContain("The monthly visitor budget has been reached."));
    expect(shadow.textContent).toMatch(/paused/i);
    expect(shadow.textContent).toMatch(/2027|Jan/i);
    const links = [...shadow.querySelectorAll("a")].filter((a) => a.href === "https://cdn.example/latest.pdf");
    expect(links.length).toBeGreaterThanOrEqual(1);
  });

  it("falls back to apiOrigin/api/public/resume when 503 paused omits latestResumeUrl", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            paused: true,
            kind: "paused",
            error: "Budget spent.",
          }),
          { status: 503, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    const { shadow } = mountEmbed();
    setTextareaValue(shadow.querySelector("textarea") as HTMLTextAreaElement, "Role text");
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await waitFor(() => expect(shadow.textContent).toContain("Budget spent."));
    const statusArea = shadow.querySelector('[data-da-status]') as HTMLElement;
    const latestLink = statusArea.querySelector("a") as HTMLAnchorElement;
    expect(latestLink.href).toBe(`${API_ORIGIN}/api/public/resume`);
  });

  it("renders rate-limit state on 429 with formatted retry message and Latest resume link", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: "Rate limit exceeded.",
            kind: "rate-limit",
            retryAfterSeconds: 125,
          }),
          { status: 429, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    const { shadow } = mountEmbed();
    setTextareaValue(shadow.querySelector("textarea") as HTMLTextAreaElement, "Role text");
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await waitFor(() => expect(shadow.textContent).toContain("Rate limit exceeded."));
    expect(shadow.textContent).toContain("Try again in 3 minutes.");
    const statusArea = shadow.querySelector('[data-da-status]') as HTMLElement;
    expect((statusArea.querySelector("a") as HTMLAnchorElement).href).toBe(`${API_ORIGIN}/api/public/resume`);
  });

  it("falls back to Retry-After header when retryAfterSeconds is null on 429", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: "Rate limit exceeded.",
            kind: "rate-limit",
            retryAfterSeconds: null,
          }),
          { status: 429, headers: { "content-type": "application/json", "retry-after": "45" } },
        ),
      ),
    );

    const { shadow } = mountEmbed();
    setTextareaValue(shadow.querySelector("textarea") as HTMLTextAreaElement, "Role text");
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await waitFor(() => expect(shadow.textContent).toContain("Try again in 45 seconds."));
  });

  it("handles 403/400/SSE error and network failures clearly", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "This site is not allowed." }), { status: 403, headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "Posting is too short." }), { status: 400, headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(makeChunkedSseResponse(['event: error\ndata: {"error":"AI provider failed.","kind":"provider"}\n\n']))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchMock);

    const { shadow } = mountEmbed();
    setTextareaValue(shadow.querySelector("textarea") as HTMLTextAreaElement, "Role text");
    const submit = () => shadow.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    submit();
    await waitFor(() => expect(shadow.textContent).toContain("This site is not allowed."));

    submit();
    await waitFor(() => expect(shadow.textContent).toContain("Posting is too short."));

    submit();
    await waitFor(() => expect(shadow.textContent).toContain("AI provider failed."));

    submit();
    await waitFor(() => expect(shadow.textContent).toMatch(/couldn't reach/i));
  });

  it("escapes untrusted server strings and rejects javascript: URLs (XSS safety)", async () => {
    const payload = '<img src=x onerror="window.__xss=true">';
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        makeChunkedSseResponse([
          `event: result\ndata: ${JSON.stringify({
            pdfUrl: "javascript:window.__xss=true",
            matchNotes: {
              band: payload,
              hit: 1,
              total: 2,
              met: [{ requirement: payload, note: payload }],
              gaps: [{ requirement: payload, note: payload }],
            },
            headline: payload,
            summary: payload,
            unverified: [{ label: payload, facts: [payload] }],
          })}\n\n`,
        ]),
      ),
    );

    const { shadow } = mountEmbed();
    setTextareaValue(shadow.querySelector("textarea") as HTMLTextAreaElement, payload);
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await waitFor(() => expect(shadow.textContent).toContain(payload));
    expect(shadow.querySelectorAll("img")).toHaveLength(0);
    expect((window as unknown as { __xss?: boolean }).__xss).toBeUndefined();
    const badLinks = [...shadow.querySelectorAll("a")].filter((a) => a.getAttribute("href")?.startsWith("javascript:"));
    expect(badLinks).toHaveLength(0);
  });
});
