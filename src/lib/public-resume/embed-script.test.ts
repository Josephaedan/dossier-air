// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { VISITOR_POSTING_NOTICE } from "@/lib/leads";

import { buildEmbedScript } from "./embed-script";
import { DEFAULT_EMBED_APPEARANCE, EMBED_FONTS, type EmbedAppearance } from "./embed-appearance";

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
  appearance,
  preview,
  parent = document.body,
}: {
  scriptSrc?: string | null;
  fallbackOrigin?: string;
  dataTarget?: string;
  appearance?: EmbedAppearance;
  preview?: boolean;
  /** Where the script tag sits, for tests that style the host page around it. */
  parent?: HTMLElement;
} = {}): { host: HTMLElement; shadow: ShadowRoot; script: HTMLScriptElement } {
  const script = document.createElement("script");
  if (scriptSrc) script.src = scriptSrc;
  if (dataTarget) script.setAttribute("data-target", dataTarget);
  parent.appendChild(script);

  const code = buildEmbedScript(fallbackOrigin, appearance, { preview });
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
  document.body.removeAttribute("style");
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

    expect(shadow.textContent).toContain(VISITOR_POSTING_NOTICE);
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

    await waitFor(() => expect(shadow.textContent).toContain("View tailored resume (PDF)"));
    expect(shadow.textContent).toContain("Strong fit");
    expect(shadow.textContent).toContain("2 / 3");
    expect(shadow.textContent).toContain("TypeScript");
    expect(shadow.textContent).toContain("5 years");
    expect(shadow.textContent).toContain("Postgres");
    expect(shadow.textContent).toContain("Kubernetes");
    expect(shadow.textContent).toContain("Not listed");
    expect(shadow.textContent).toContain("Tailored summary for Acme.");
    expect(shadow.textContent).toContain("5 years");

    const pdfLink = [...shadow.querySelectorAll("a")].find((a) => /View tailored resume/i.test(a.textContent ?? ""))!;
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
    // The only picture is the Latest resume's thumbnail, which the widget made itself.
    expect([...shadow.querySelectorAll("img")].filter((img) => !img.classList.contains("da-thumb-img"))).toHaveLength(0);
    expect((window as unknown as { __xss?: boolean }).__xss).toBeUndefined();
    const badLinks = [...shadow.querySelectorAll("a")].filter((a) => a.getAttribute("href")?.startsWith("javascript:"));
    expect(badLinks).toHaveLength(0);
  });
});

// ─── Appearance, branding and preview (#21 review) ───────────────────────────

const widgetOf = (shadow: ShadowRoot) => shadow.querySelector(".da-widget") as HTMLElement;
const variable = (shadow: ShadowRoot, name: string) => widgetOf(shadow).style.getPropertyValue(name);

/** A host page: a wrapper with its own look, the script tag inside it, and optionally a link and a button of its own. */
function hostPage(
  wrapperStyle: string,
  { link, button, bodyStyle }: { link?: string; button?: string; bodyStyle?: string } = {},
): HTMLElement {
  document.body.setAttribute("style", bodyStyle ?? "");
  const wrapper = document.createElement("div");
  wrapper.setAttribute("style", wrapperStyle);
  if (link) {
    const a = document.createElement("a");
    a.href = "#";
    a.textContent = "About";
    a.setAttribute("style", link);
    wrapper.appendChild(a);
  }
  if (button) {
    const b = document.createElement("button");
    b.textContent = "Hire me";
    b.setAttribute("style", button);
    wrapper.appendChild(b);
  }
  document.body.appendChild(wrapper);
  return wrapper;
}

describe("the Dossier Air footer (#21 review)", () => {
  it("shows the logo and “Dossier Air™” at the bottom right, last in the widget", () => {
    const { shadow } = mountEmbed();
    const footer = widgetOf(shadow).lastElementChild as HTMLElement;
    expect(footer.className).toBe("da-footer");
    expect(footer.textContent).toBe("Dossier Air™");
    expect(shadow.querySelector("style")!.textContent).toMatch(/\.da-footer\s*\{[^}]*justify-content:\s*flex-end/);
  });

  it("keeps it small and muted but readable, with the logo hidden from assistive technology", () => {
    const { shadow } = mountEmbed();
    const css = shadow.querySelector("style")!.textContent!;
    expect(css).toMatch(/\.da-brand\s*\{[^}]*color:\s*var\(--dossier-muted/);
    expect(css).toMatch(/\.da-brand\s*\{[^}]*font-size:\s*0\.75rem/);
    expect(css).not.toMatch(/\.da-brand\s*\{[^}]*opacity/);
    const logo = shadow.querySelector(".da-footer svg") as SVGElement;
    expect(logo.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(logo.getAttribute("aria-hidden")).toBe("true");
    expect(logo.getAttribute("focusable")).toBe("false");
    expect(logo.getAttribute("viewBox")).toBe("0 0 64 64");
    expect(logo.querySelector("title")).toBeNull();
    // The name is text beside it, not an image's label.
    expect(shadow.querySelector(".da-footer span span")!.textContent).toBe("Dossier Air™");
  });

  it("writes the ™ as an escape, so the script reads the same in any character set", () => {
    const code = buildEmbedScript("https://dossier.example");
    expect(code).toContain("Dossier Air\\u2122");
    expect(code).not.toContain("™");
  });

  it("draws the same mark as the app's icon, built with DOM APIs", () => {
    const icon = readFileSync(resolve(process.cwd(), "src/app/icon.svg"), "utf8");
    const iconPaths = [...icon.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((match) => match[1]);
    expect(iconPaths).toHaveLength(2);
    const { shadow } = mountEmbed();
    const drawn = [...shadow.querySelectorAll(".da-footer svg path")].map((path) => path.getAttribute("d"));
    expect(drawn).toEqual(iconPaths);
    expect(shadow.querySelectorAll(".da-footer svg rect")).toHaveLength(1);
    expect(shadow.querySelector(".da-footer")!.innerHTML).not.toMatch(/<script|onload|href=/i);
  });
});

describe("the appearance given to the script (#21 review)", () => {
  it("injects it as data with the same escaping as the other values, never as CSS text", () => {
    const code = buildEmbedScript("https://dossier.example", { ...DEFAULT_EMBED_APPEARANCE, mode: "custom", accent: "#38bdf8", font: "serif", radius: 16 });
    expect(code).toContain(`var APPEARANCE = ${JSON.stringify({ mode: "custom", accent: "#38bdf8", background: "#ffffff", text: "#1a1a18", fontStack: EMBED_FONTS.serif.stack, radius: 16 })};`);
    expect(code).not.toMatch(/--dossier-accent:\s*#38bdf8/);
    expect(() => new Function(code)).not.toThrow();
  });

  it("is Match my site when none is given", () => {
    expect(buildEmbedScript("https://dossier.example")).toContain('var APPEARANCE = {"mode":"match"};');
  });

  it("can't be made to carry CSS or script, whatever it is given", () => {
    const hostile = { mode: "custom", accent: "red;}</style><script>alert(1)</script>", background: "url(//evil.example)", text: "#fff", font: "x}</script>", radius: "1e9" };
    const code = buildEmbedScript("https://dossier.example", hostile as never);
    expect(code).not.toContain("</script>");
    expect(code).not.toContain("alert(1)");
    expect(code).not.toContain("evil.example");
    expect(code).toContain(`"accent":"${DEFAULT_EMBED_APPEARANCE.accent}"`);
    expect(code).toContain('"fontStack":null');
    expect(() => new Function(code)).not.toThrow();
  });
});

describe("a Custom appearance (#21 review)", () => {
  const dark: EmbedAppearance = { mode: "custom", accent: "#38bdf8", background: "#111318", text: "#f3f4f6", font: "serif", radius: 16 };

  it("sets the colours, font and radius on the widget, with the rest worked out from them", () => {
    const { shadow } = mountEmbed({ appearance: dark });
    expect(variable(shadow, "--dossier-bg")).toBe("#111318");
    expect(variable(shadow, "--dossier-text")).toBe("#f3f4f6");
    expect(variable(shadow, "--dossier-accent")).toBe("#38bdf8");
    expect(variable(shadow, "--dossier-font")).toBe(EMBED_FONTS.serif.stack);
    expect(variable(shadow, "--dossier-radius")).toBe("16px");
    expect(variable(shadow, "--dossier-surface")).toBe("#1c1e23");
    expect(variable(shadow, "--dossier-border")).toBe("#35373c");
    expect(variable(shadow, "--dossier-muted")).toBe("#abacaf");
    // Dark text on the light-blue accent.
    expect(variable(shadow, "--dossier-accent-text")).toBe("#111111");
  });

  it("uses white text on a dark accent", () => {
    const { shadow } = mountEmbed({ appearance: { ...dark, accent: "#1f4e5f" } });
    expect(variable(shadow, "--dossier-accent-text")).toBe("#ffffff");
  });

  it("leaves the font to the host page for Inherit from my site", () => {
    const { shadow } = mountEmbed({ appearance: { ...dark, font: "inherit" } });
    expect(variable(shadow, "--dossier-font")).toBe("");
  });

  it("keeps muted text readable on the surface it sits on as well as on the background", () => {
    // The default light look: muted text mixed from the two is readable on white, and on the slightly darker surface.
    const { shadow } = mountEmbed({ appearance: { ...DEFAULT_EMBED_APPEARANCE, mode: "custom" } });
    expect(variable(shadow, "--dossier-muted")).toBe("#636362");
    // Here the mix (#757575) reads on white (4.6:1) but not on the surface (4.2:1), so muted text is the text colour.
    const { shadow: tight } = mountEmbed({ appearance: { ...DEFAULT_EMBED_APPEARANCE, mode: "custom", background: "#ffffff", text: "#343434" } });
    expect(variable(tight, "--dossier-muted")).toBe("#343434");
  });

  it("keeps muted text readable on the background", () => {
    const { shadow } = mountEmbed({ appearance: { ...dark, background: "#777777", text: "#808080" } });
    // Mixing the two can't reach 4.5:1 here, so muted text is the text colour itself.
    expect(variable(shadow, "--dossier-muted")).toBe("#808080");
  });

  it("is not changed by the host page's styles", () => {
    const wrapper = hostPage("background:#ffffff;color:#000000;font-family:Georgia", { button: "background:#ff6600" });
    const { shadow } = mountEmbed({ appearance: dark, parent: wrapper });
    expect(variable(shadow, "--dossier-bg")).toBe("#111318");
    expect(variable(shadow, "--dossier-accent")).toBe("#38bdf8");
  });
});

describe("Match my site (#21 review)", () => {
  it("takes the font, text colour and background from the page around the widget", () => {
    const wrapper = hostPage("background:#111318;color:#e5e7eb;font-family:Georgia, serif");
    const { shadow } = mountEmbed({ parent: wrapper });
    expect(variable(shadow, "--dossier-font")).toBe("Georgia, serif");
    expect(variable(shadow, "--dossier-text")).toBe("#e5e7eb");
    expect(variable(shadow, "--dossier-bg")).toBe("#111318");
    expect(variable(shadow, "--dossier-surface")).not.toBe("");
    expect(variable(shadow, "--dossier-border")).not.toBe("");
    expect(variable(shadow, "--dossier-muted")).not.toBe("");
  });

  it("reads them from the target element's surroundings when mounted with data-target", () => {
    const wrapper = hostPage("background:#fdf6e3;color:#073642;font-family:monospace");
    const target = document.createElement("section");
    target.id = "slot";
    wrapper.appendChild(target);
    const { shadow, host } = mountEmbed({ dataTarget: "#slot" });
    expect(host).toBe(target);
    expect(variable(shadow, "--dossier-bg")).toBe("#fdf6e3");
    expect(variable(shadow, "--dossier-text")).toBe("#073642");
    expect(variable(shadow, "--dossier-font")).toBe("monospace");
  });

  it("looks past transparent elements for the background, up to the page", () => {
    const wrapper = hostPage("background:transparent;color:#e5e7eb", { bodyStyle: "background:#0f172a" });
    const inner = document.createElement("div");
    inner.setAttribute("style", "background:rgba(0,0,0,0)");
    wrapper.appendChild(inner);
    const { shadow } = mountEmbed({ parent: inner });
    expect(variable(shadow, "--dossier-bg")).toBe("#0f172a");
  });

  it("blends a see-through background with what's behind it", () => {
    const wrapper = hostPage("background:rgba(0,0,0,0.5);color:#ffffff", { bodyStyle: "background:#ffffff" });
    const { shadow } = mountEmbed({ parent: wrapper });
    expect(variable(shadow, "--dossier-bg")).toBe("#808080");
  });

  it("falls back to the defaults when every background is transparent", () => {
    const wrapper = hostPage("color:#1a1a18");
    const { shadow } = mountEmbed({ parent: wrapper });
    expect(variable(shadow, "--dossier-bg")).toBe(DEFAULT_EMBED_APPEARANCE.background);
  });

  it("uses the default text colour when the page's would be unreadable on the background", () => {
    // Light text, but nothing sets a background: the page is white.
    const wrapper = hostPage("color:#f3f4f6");
    const { shadow } = mountEmbed({ parent: wrapper });
    expect(variable(shadow, "--dossier-text")).toBe(DEFAULT_EMBED_APPEARANCE.text);
  });

  it("falls back to the defaults for values it can't read", () => {
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.spyOn(window, "getComputedStyle").mockImplementation((node: Element, pseudo?: string | null) => {
      const style = real(node, pseudo);
      return new Proxy(style, {
        get: (target, key) => {
          if (key === "color") return "lab(50% 40 59)";
          if (key === "backgroundColor") return "not-a-colour";
          if (key === "fontFamily") return "";
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });
    const { shadow } = mountEmbed();
    expect(variable(shadow, "--dossier-bg")).toBe(DEFAULT_EMBED_APPEARANCE.background);
    expect(variable(shadow, "--dossier-text")).toBe(DEFAULT_EMBED_APPEARANCE.text);
    expect(variable(shadow, "--dossier-accent")).toBe(DEFAULT_EMBED_APPEARANCE.accent);
    expect(variable(shadow, "--dossier-font")).toBe("");
  });

  it("asks the browser to turn colours it doesn't parse itself, such as oklch(), into ones it does", () => {
    const wrapper = hostPage("background:#0f172a;color:#e5e7eb");
    const button = document.createElement("button");
    wrapper.appendChild(button);
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((node: Element, pseudo?: string | null) => {
      const style = real(node, pseudo);
      if (node !== button) return style;
      return new Proxy(style, { get: (target, key) => (key === "backgroundColor" ? "oklch(0.72 0.19 150)" : Reflect.get(target, key)) });
    });
    let filled = "";
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      set fillStyle(value: string) {
        filled = value;
      },
      // Chrome's canvas answers in sRGB: a named colour as #rrggbb, an invalid one by keeping the last value.
      get fillStyle() {
        return filled.startsWith("oklch") ? "#16a34a" : filled;
      },
    } as unknown as CanvasRenderingContext2D);
    const { shadow } = mountEmbed({ parent: wrapper });
    expect(variable(shadow, "--dossier-accent")).toBe("#16a34a");
  });

  describe("the accent", () => {
    const FALLBACK_ACCENT = DEFAULT_EMBED_APPEARANCE.accent;

    it("is the page's primary button colour, with text that reads on it", () => {
      const wrapper = hostPage("background:#ffffff;color:#222222", { link: "color:#0000ee", button: "background:#ff6600;border-radius:6px" });
      const { shadow } = mountEmbed({ parent: wrapper });
      expect(variable(shadow, "--dossier-accent")).toBe("#ff6600");
      expect(variable(shadow, "--dossier-accent-text")).toBe("#111111");
      expect(variable(shadow, "--dossier-radius")).toBe("6px");
    });

    it("is the page's link colour when there's no button", () => {
      const wrapper = hostPage("background:#0f172a;color:#e5e7eb", { link: "color:#38bdf8" });
      const { shadow } = mountEmbed({ parent: wrapper });
      expect(variable(shadow, "--dossier-accent")).toBe("#38bdf8");
    });

    it("prefers what's near the widget to the first link on the page", () => {
      document.body.setAttribute("style", "background:#ffffff");
      const nav = document.createElement("a");
      nav.href = "#top";
      nav.setAttribute("style", "color:#dc2626");
      document.body.appendChild(nav);
      const wrapper = hostPage("color:#222222", { link: "color:#16a34a" });
      const { shadow } = mountEmbed({ parent: wrapper });
      expect(variable(shadow, "--dossier-accent")).toBe("#16a34a");
    });

    it("looks further out when nothing near the widget has a colour", () => {
      document.body.setAttribute("style", "background:#ffffff");
      const nav = document.createElement("a");
      nav.href = "#top";
      nav.setAttribute("style", "color:#dc2626");
      document.body.appendChild(nav);
      const wrapper = hostPage("color:#222222");
      const { shadow } = mountEmbed({ parent: wrapper });
      expect(variable(shadow, "--dossier-accent")).toBe("#dc2626");
    });

    it("ignores grey buttons and links, which aren't an accent", () => {
      const wrapper = hostPage("background:#ffffff;color:#222222", { link: "color:#444444", button: "background:#cccccc" });
      const { shadow } = mountEmbed({ parent: wrapper });
      expect(variable(shadow, "--dossier-accent")).toBe(FALLBACK_ACCENT);
    });

    it("ignores a colour that wouldn't show on the background", () => {
      const wrapper = hostPage("background:#0f172a;color:#e5e7eb", { link: "color:#0b1220" });
      const { shadow } = mountEmbed({ parent: wrapper });
      expect(variable(shadow, "--dossier-accent")).not.toBe("#0b1220");
    });

    it("is the text colour when the default accent wouldn't show on a dark page", () => {
      const wrapper = hostPage("background:#111318;color:#e5e7eb");
      const { shadow } = mountEmbed({ parent: wrapper });
      expect(variable(shadow, "--dossier-accent")).toBe("#e5e7eb");
    });

    it("leaves the corner radius alone when the page's button is a pill", () => {
      const wrapper = hostPage("background:#ffffff;color:#222222", { button: "background:#ff6600;border-radius:999px" });
      const { shadow } = mountEmbed({ parent: wrapper });
      expect(variable(shadow, "--dossier-radius")).toBe("");
    });
  });
});

describe("the page's own --dossier-* variables win (#21 review)", () => {
  it("keeps a variable set on a parent of the widget, and still fills in the rest", () => {
    const wrapper = hostPage("--dossier-accent:#ff0000;background:#111318;color:#e5e7eb");
    const { shadow } = mountEmbed({ parent: wrapper });
    expect(variable(shadow, "--dossier-accent")).toBe("");
    expect(variable(shadow, "--dossier-bg")).toBe("#111318");
  });

  it("keeps variables set on :root and on the target element itself", () => {
    document.documentElement.style.setProperty("--dossier-text", "#123456");
    const wrapper = hostPage("background:#111318");
    const target = document.createElement("section");
    target.id = "slot";
    target.setAttribute("style", "--dossier-bg:#222222");
    wrapper.appendChild(target);
    try {
      const { shadow } = mountEmbed({ dataTarget: "#slot" });
      expect(variable(shadow, "--dossier-text")).toBe("");
      expect(variable(shadow, "--dossier-bg")).toBe("");
      expect(variable(shadow, "--dossier-surface")).not.toBe("");
    } finally {
      document.documentElement.style.removeProperty("--dossier-text");
    }
  });

  it("wins over a Custom appearance too", () => {
    const wrapper = hostPage("--dossier-accent:#ff0000;--dossier-radius:2px");
    const { shadow } = mountEmbed({
      parent: wrapper,
      appearance: { mode: "custom", accent: "#38bdf8", background: "#111318", text: "#f3f4f6", font: "serif", radius: 16 },
    });
    expect(variable(shadow, "--dossier-accent")).toBe("");
    expect(variable(shadow, "--dossier-radius")).toBe("");
    expect(variable(shadow, "--dossier-bg")).toBe("#111318");
  });

  it("doesn't count what an earlier mount set, when mounted again", () => {
    const wrapper = hostPage("background:#111318;color:#e5e7eb");
    const target = document.createElement("section");
    target.id = "slot";
    wrapper.appendChild(target);
    mountEmbed({ dataTarget: "#slot" });
    const { shadow } = mountEmbed({ dataTarget: "#slot" });
    expect(variable(shadow, "--dossier-bg")).toBe("#111318");
  });
});

describe("the preview build (#21 review)", () => {
  it("sends nothing when the form is submitted, and says so", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { shadow } = mountEmbed({ preview: true });
    setTextareaValue(shadow.querySelector("textarea") as HTMLTextAreaElement, "Staff Engineer at Acme");
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(shadow.querySelector("[data-da-status]")!.textContent).toMatch(/preview.*nothing is sent/i);
    expect((shadow.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it("still asks for a posting first, as the real widget does", () => {
    const { shadow } = mountEmbed({ preview: true });
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(shadow.querySelector('[role="alert"]')!.textContent).toMatch(/paste a job posting/i);
  });

  it("is off in the script the route serves", () => {
    expect(buildEmbedScript("https://dossier.example")).toContain("var PREVIEW = false;");
    expect(buildEmbedScript("https://dossier.example", undefined, { preview: true })).toContain("var PREVIEW = true;");
  });
});

// ─── The resume preview (#21) ────────────────────────────────────────────────

const LATEST_URL = `${API_ORIGIN}/api/public/resume`;
const THUMBNAIL_URL = `${API_ORIGIN}/api/public/resume/preview`;

/** What the browser says about itself, as `window.matchMedia` and `navigator.pdfViewerEnabled` give it. */
function stubBrowser({ coarse = false, wide = true, pdfViewer }: { coarse?: boolean; wide?: boolean; pdfViewer?: boolean } = {}) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("pointer: coarse") ? coarse : query.includes("min-width") ? wide : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("navigator", { ...navigator, pdfViewerEnabled: pdfViewer });
}

const thumbnailCard = (shadow: ShadowRoot) => shadow.querySelector(".da-latest") as HTMLElement;
const thumbnail = (shadow: ShadowRoot) => shadow.querySelector(".da-thumb-img") as HTMLImageElement;
const previewButton = (shadow: ShadowRoot) => [...shadow.querySelectorAll("button")].find((b) => /preview/i.test(b.textContent ?? "")) as HTMLButtonElement | undefined;
const frames = (shadow: ShadowRoot) => [...shadow.querySelectorAll("iframe")] as HTMLIFrameElement[];

describe("the button that opens the Latest resume", () => {
  it("says it opens the PDF, not that it downloads it, in the header and in the warning panels", async () => {
    const { shadow } = mountEmbed();
    const links = [...shadow.querySelectorAll("a.da-btn")].map((a) => a.textContent);
    expect(links).toEqual(["View latest resume (PDF)"]);
    expect(shadow.textContent).not.toMatch(/download/i);
    expect(shadow.textContent).toContain("View the latest version or tailor it to a job posting.");

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ kind: "paused", error: "Paused." }), { status: 503, headers: { "content-type": "application/json" } })));
    setTextareaValue(shadow.querySelector("textarea") as HTMLTextAreaElement, "Staff Engineer at Acme");
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => expect(shadow.querySelector("[data-da-status] a")).not.toBeNull());
    expect(shadow.querySelector("[data-da-status] a")!.textContent).toBe("View latest resume (PDF)");
  });
});

describe("the Latest resume's thumbnail", () => {
  beforeEach(() => stubBrowser());

  it("is the first page, as a link that opens the PDF in a new tab, once the picture has loaded", () => {
    const { shadow } = mountEmbed();
    const card = thumbnailCard(shadow);
    // Nothing shows (no empty frame) until the picture is there.
    expect(card.hidden).toBe(true);
    expect(thumbnail(shadow).src).toBe(THUMBNAIL_URL);
    thumbnail(shadow).dispatchEvent(new Event("load"));
    expect(card.hidden).toBe(false);

    const link = card.querySelector("a") as HTMLAnchorElement;
    expect(link.href).toBe(LATEST_URL);
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener noreferrer");
    expect(thumbnail(shadow).alt).toBe("First page of the latest resume");
    // Neither the picture nor the link repeats the button's name.
    expect(link.textContent).toBe("");
  });

  it("falls back to the button alone when the picture can't be loaded: still being prepared (503), or gone", () => {
    const { shadow } = mountEmbed();
    thumbnail(shadow).dispatchEvent(new Event("error"));
    expect(shadow.querySelector(".da-latest")).toBeNull();
    expect(shadow.querySelector(".da-thumb")).toBeNull();
    expect((shadow.querySelector("a.da-btn") as HTMLAnchorElement).href).toBe(LATEST_URL);
  });

  it("is read from the deployment the script was loaded from", () => {
    const { shadow } = mountEmbed({ scriptSrc: "https://other.example/api/public/embed.js" });
    expect(thumbnail(shadow).src).toBe("https://other.example/api/public/resume/preview");
    expect((thumbnailCard(shadow).querySelector("a") as HTMLAnchorElement).href).toBe("https://other.example/api/public/resume");
  });

  it("is shown in the Embed page's preview too, which sends nothing for tailoring", () => {
    const { shadow } = mountEmbed({ preview: true });
    expect(thumbnail(shadow).src).toBe(THUMBNAIL_URL);
  });

  it("is shown on a phone as well, where it opens the PDF in a new tab", () => {
    stubBrowser({ coarse: true });
    const { shadow } = mountEmbed();
    thumbnail(shadow).dispatchEvent(new Event("load"));
    expect(thumbnailCard(shadow).hidden).toBe(false);
    expect(previewButton(shadow)).toBeUndefined();
  });
});

describe("the Preview that shows the PDF in the widget", () => {
  it("is offered on a desktop browser with a built-in PDF viewer, and starts closed with nothing loaded", () => {
    stubBrowser({ pdfViewer: true });
    const { shadow } = mountEmbed();
    const button = previewButton(shadow)!;
    expect(button.textContent).toBe("Preview");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.type).toBe("button");
    expect(frames(shadow)).toHaveLength(0);
  });

  it("opens the Latest resume in an iframe with a title, and closes it again, removing the frame", () => {
    stubBrowser({ pdfViewer: true });
    const { shadow } = mountEmbed();
    const button = previewButton(shadow)!;
    button.click();
    const [frame] = frames(shadow);
    expect(frame.src).toBe(`${LATEST_URL}#view=FitH`);
    expect(frame.title).toBe("Latest resume (PDF preview)");
    expect(frame.hasAttribute("sandbox")).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.textContent).toBe("Hide preview");
    expect(shadow.getElementById(button.getAttribute("aria-controls")!)!.contains(frame)).toBe(true);

    button.click();
    expect(frames(shadow)).toHaveLength(0);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.textContent).toBe("Preview");
  });

  it("takes the thumbnail's place while it's open", () => {
    stubBrowser({ pdfViewer: true });
    const { shadow } = mountEmbed();
    thumbnail(shadow).dispatchEvent(new Event("load"));
    previewButton(shadow)!.click();
    expect(thumbnailCard(shadow).hidden).toBe(true);
    previewButton(shadow)!.click();
    expect(thumbnailCard(shadow).hidden).toBe(false);
  });

  it("works whether or not the thumbnail loaded", () => {
    stubBrowser({ pdfViewer: true });
    const { shadow } = mountEmbed();
    thumbnail(shadow).dispatchEvent(new Event("error"));
    previewButton(shadow)!.click();
    expect(frames(shadow)).toHaveLength(1);
    previewButton(shadow)!.click();
    expect(shadow.querySelector(".da-latest")).toBeNull();
  });

  it("is shown in the Embed page's preview, since it's the Owner's own Latest resume", () => {
    stubBrowser({ pdfViewer: true });
    const { shadow } = mountEmbed({ preview: true });
    previewButton(shadow)!.click();
    expect(frames(shadow)[0].src).toBe(`${LATEST_URL}#view=FitH`);
  });

  describe("is not offered where a browser can't show a PDF in a frame", () => {
    it("on a touch screen: Android Chrome shows nothing in a frame, and iOS only the first page", () => {
      stubBrowser({ coarse: true, pdfViewer: true });
      expect(previewButton(mountEmbed().shadow)).toBeUndefined();
    });

    it("on a narrow screen", () => {
      stubBrowser({ wide: false, pdfViewer: true });
      expect(previewButton(mountEmbed().shadow)).toBeUndefined();
    });

    it("when the browser says it has no PDF viewer (or it's turned off), which would turn the frame into a download", () => {
      stubBrowser({ pdfViewer: false });
      expect(previewButton(mountEmbed().shadow)).toBeUndefined();
    });

    it("when the browser can't say what it is: no matchMedia at all", () => {
      vi.stubGlobal("matchMedia", undefined);
      expect(previewButton(mountEmbed().shadow)).toBeUndefined();
    });
  });

  it("is offered where the browser doesn't say whether it has a PDF viewer (pdfViewerEnabled is new), which Firefox and Safari have for years", () => {
    stubBrowser({ pdfViewer: undefined });
    expect(previewButton(mountEmbed().shadow)).toBeDefined();
  });

  it("never leaves the page unusable: the form and the footer stay after it", () => {
    stubBrowser({ pdfViewer: true });
    const { shadow } = mountEmbed();
    previewButton(shadow)!.click();
    const parts = [...shadow.querySelector(".da-widget")!.children].map((node) => node.className);
    expect(parts.indexOf("da-preview")).toBeLessThan(parts.indexOf("da-form"));
    expect(parts.at(-1)).toBe("da-footer");
  });
});

describe("the Tailored resume's Preview (#21)", () => {
  const result = (pdfUrl: string) =>
    vi.fn(async () => makeChunkedSseResponse([`event: result\ndata: ${JSON.stringify({ pdfUrl, matchNotes: { band: "Strong", hit: 1, total: 1, met: [], gaps: [] } })}\n\n`]));
  async function tailor(pdfUrl: string) {
    vi.stubGlobal("fetch", result(pdfUrl));
    const { shadow } = mountEmbed();
    setTextareaValue(shadow.querySelector("textarea") as HTMLTextAreaElement, "Staff Engineer at Acme");
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => expect(shadow.textContent).toContain("Match notes"));
    return shadow;
  }
  const statusButton = (shadow: ShadowRoot) => [...shadow.querySelectorAll("[data-da-status] button")].find((b) => /preview/i.test(b.textContent ?? "")) as HTMLButtonElement | undefined;

  it("shows the tailored PDF in a frame of its own, with the Latest resume's controls untouched", async () => {
    stubBrowser({ pdfViewer: true });
    const pdfUrl = `${API_ORIGIN}/api/public/tailor/0b6f1d2e-4a3c-4b8e-9f10-2c3d4e5f6a7b`;
    const shadow = await tailor(pdfUrl);
    statusButton(shadow)!.click();
    const frame = shadow.querySelector("[data-da-status] iframe") as HTMLIFrameElement;
    expect(frame.src).toBe(`${pdfUrl}#view=FitH`);
    expect(frame.title).toBe("Tailored resume (PDF preview)");
    expect(frames(shadow)).toHaveLength(1);
    statusButton(shadow)!.click();
    expect(frames(shadow)).toHaveLength(0);
  });

  it("is not offered on a phone, where the button opens the PDF in a new tab", async () => {
    stubBrowser({ coarse: true });
    const shadow = await tailor(`${API_ORIGIN}/api/public/tailor/abc`);
    expect(statusButton(shadow)).toBeUndefined();
    expect(([...shadow.querySelectorAll("[data-da-status] a")] as HTMLAnchorElement[]).map((a) => a.href)).toEqual([`${API_ORIGIN}/api/public/tailor/abc`]);
  });

  it("is only offered for the deployment's own address, never a frame of another site", async () => {
    stubBrowser({ pdfViewer: true });
    const shadow = await tailor("https://elsewhere.example/resume.pdf");
    expect(statusButton(shadow)).toBeUndefined();
    expect((shadow.querySelector("[data-da-status] a") as HTMLAnchorElement).href).toBe("https://elsewhere.example/resume.pdf");
  });

  it("is not offered for an address that isn't http(s)", async () => {
    stubBrowser({ pdfViewer: true });
    const shadow = await tailor("javascript:window.__xss=true");
    expect(statusButton(shadow)).toBeUndefined();
    expect(frames(shadow)).toHaveLength(0);
  });
});

describe("the preview's look (#21)", () => {
  it("takes its colours, border and radius from the widget's --dossier-* variables, so it follows Match my site and Custom, light or dark", () => {
    const css = (buildEmbedScript(API_ORIGIN).match(/var STYLES = (.*);\n/) ?? [])[1] ?? "";
    for (const selector of [".da-thumb", ".da-frame"]) {
      const rule = new RegExp(`${selector.replace(".", "\\.")} \\{[^}]*\\}`).exec(JSON.parse(css))?.[0] ?? "";
      expect(rule, selector).toMatch(/border: 1px solid var\(--dossier-border/);
      expect(rule, selector).toMatch(/var\(--dossier-radius/);
    }
    expect(JSON.parse(css)).toMatch(/\.da-thumb:hover \{[^}]*var\(--dossier-accent/);
  });
});

