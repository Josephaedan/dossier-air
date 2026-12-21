import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_EMBED_APPEARANCE, type EmbedAppearance } from "@/lib/public-resume/embed-appearance";

import { EmbedPreview } from "./embed-preview";

const custom: EmbedAppearance = { mode: "custom", accent: "#38bdf8", background: "#111318", text: "#f3f4f6", font: "serif", radius: 16 };

/** Keeps what the script is made of, which jsdom's Blob can't give back. */
class RecordingBlob {
  code: string;
  type: string;
  constructor(parts: string[], options?: { type?: string }) {
    this.code = parts.join("");
    this.type = options?.type ?? "";
  }
}

let blobs: RecordingBlob[];
const revoked: string[] = [];
const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };

beforeEach(() => {
  vi.useFakeTimers();
  blobs = [];
  revoked.length = 0;
  vi.stubGlobal("Blob", RecordingBlob);
  URL.createObjectURL = vi.fn((blob: unknown) => {
    blobs.push(blob as RecordingBlob);
    return `blob:test/${blobs.length}`;
  });
  URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  URL.createObjectURL = original.create;
  URL.revokeObjectURL = original.revoke;
});

const text = async (blob: RecordingBlob) => blob.code;
const scripts = () => [...document.querySelectorAll<HTMLScriptElement>("script[data-target]")];
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(300)));

describe("the Embed page's preview (#21 review)", () => {
  it("is a labelled region with a sample site around the widget's place", () => {
    render(<EmbedPreview appearance={DEFAULT_EMBED_APPEARANCE} sample="light" />);
    const region = screen.getByRole("region", { name: "Preview of the widget" });
    expect(region.querySelector("#embed-preview-mount")).not.toBeNull();
    // Something for "Match my site" to read: a link and a button of the sample site's own.
    expect(region.querySelector("a[href]")).not.toBeNull();
    expect(region.querySelector("button")).not.toBeNull();
  });

  it("mounts the real embed script, built for the preview, into the sample after a short pause", async () => {
    render(<EmbedPreview appearance={custom} sample="light" />);
    expect(scripts()).toHaveLength(0);
    await settle();
    expect(scripts()).toHaveLength(1);
    const script = scripts()[0];
    expect(script.getAttribute("data-target")).toBe("#embed-preview-mount");
    expect(script.src).toBe("blob:test/1");
    expect(blobs[0].type).toBe("text/javascript");
    const code = await text(blobs[0]);
    expect(code).toContain("var PREVIEW = true;");
    expect(code).toContain('"mode":"custom","accent":"#38bdf8","background":"#111318","text":"#f3f4f6"');
    expect(code).toContain(`var FALLBACK_ORIGIN = ${JSON.stringify(window.location.origin)};`);
    expect(code).toContain("Dossier Air\\u2122");
  });

  it("builds it again for each change, waiting for the typing to stop, and keeps one script at a time", async () => {
    const { rerender } = render(<EmbedPreview appearance={custom} sample="light" />);
    await settle();
    rerender(<EmbedPreview appearance={{ ...custom, accent: "#c2410c" }} sample="light" />);
    rerender(<EmbedPreview appearance={{ ...custom, accent: "#c2410d" }} sample="light" />);
    await settle();
    // The first change was overtaken before it ran.
    expect(blobs).toHaveLength(2);
    expect(await text(blobs[1])).toContain('"accent":"#c2410d"');
    expect(scripts()).toHaveLength(1);
    expect(revoked).toContain("blob:test/1");
  });

  it("builds it again on the other sample site, and the sample takes its own look", async () => {
    const { rerender } = render(<EmbedPreview appearance={DEFAULT_EMBED_APPEARANCE} sample="light" />);
    await settle();
    const site = () => screen.getByRole("region", { name: "Preview of the widget" }).firstElementChild as HTMLElement;
    const light = { background: site().style.backgroundColor, color: site().style.color };
    rerender(<EmbedPreview appearance={DEFAULT_EMBED_APPEARANCE} sample="dark" />);
    await settle();
    expect(blobs).toHaveLength(2);
    expect(site().style.backgroundColor).not.toBe(light.background);
    expect(site().style.color).not.toBe(light.color);
    expect(site()).toHaveAttribute("data-sample", "dark");
  });

  it("lets go of the script and its address once it has run", async () => {
    render(<EmbedPreview appearance={DEFAULT_EMBED_APPEARANCE} sample="light" />);
    await settle();
    act(() => void scripts()[0].dispatchEvent(new Event("load")));
    expect(scripts()).toHaveLength(0);
    expect(revoked).toEqual(["blob:test/1"]);
  });

  it("does the same if the script fails to load", async () => {
    render(<EmbedPreview appearance={DEFAULT_EMBED_APPEARANCE} sample="light" />);
    await settle();
    act(() => void scripts()[0].dispatchEvent(new Event("error")));
    expect(scripts()).toHaveLength(0);
    expect(revoked).toEqual(["blob:test/1"]);
  });

  it("cleans up when it goes away, even before the script was added", async () => {
    const early = render(<EmbedPreview appearance={custom} sample="light" />);
    early.unmount();
    await settle();
    expect(blobs).toHaveLength(0);

    const later = render(<EmbedPreview appearance={custom} sample="light" />);
    await settle();
    later.unmount();
    expect(scripts()).toHaveLength(0);
    expect(revoked).toContain("blob:test/1");
  });

  it("never sends anything itself", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<EmbedPreview appearance={custom} sample="dark" />);
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
