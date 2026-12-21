"use client";

import { useEffect, type CSSProperties } from "react";

import type { EmbedAppearance } from "@/lib/public-resume/embed-appearance";
import { buildEmbedScript } from "@/lib/public-resume/embed-script";

export type PreviewSample = "light" | "dark";

/** Where the widget goes in the sample site; the script finds it by this selector, as it would a site's own. */
const MOUNT_ID = "embed-preview-mount";
/** Typing a hex code or dragging a colour changes the appearance many times a second: build once it settles. */
const SETTLE_MS = 150;

/**
 * Two made-up sites for "Match my site" to look at: a font, text and page colours, and a link and a
 * button of their own, as the script reads them from a real page. The text colours are readable on
 * their pages, since the preview is part of this one.
 */
const SAMPLES: Record<PreviewSample, { page: CSSProperties; link: string; button: CSSProperties }> = {
  light: {
    page: { background: "#fbf8f3", color: "#2a2622", fontFamily: 'Georgia, "Times New Roman", serif' },
    link: "#b45309",
    button: { background: "#b45309", color: "#ffffff", borderRadius: 6 },
  },
  dark: {
    page: { background: "#0f1218", color: "#e6e8ee", fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' },
    link: "#38bdf8",
    button: { background: "#38bdf8", color: "#08121c", borderRadius: 999 },
  },
};

/**
 * The widget as it will look on the Owner's site, with changes not yet saved. It's the real embed script,
 * built here with the draft appearance and `preview: true` (so nothing it does reaches the network),
 * and run against a sample site on this page. The script is loaded from a Blob address: the page's
 * Content-Security-Policy lets a script that one of its own scripts adds run, and nothing else.
 */
export function EmbedPreview({ appearance, sample }: { appearance: EmbedAppearance; sample: PreviewSample }) {
  useEffect(() => {
    let script: HTMLScriptElement | null = null;
    let address: string | null = null;
    const finish = () => {
      script?.remove();
      if (address) URL.revokeObjectURL(address);
      script = null;
      address = null;
    };
    const timer = setTimeout(() => {
      const code = buildEmbedScript(window.location.origin, appearance, { preview: true });
      address = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
      script = document.createElement("script");
      script.src = address;
      script.setAttribute("data-target", `#${MOUNT_ID}`);
      script.addEventListener("load", finish);
      script.addEventListener("error", finish);
      document.body.appendChild(script);
    }, SETTLE_MS);
    return () => {
      clearTimeout(timer);
      finish();
    };
  }, [appearance, sample]);

  const { page, link, button } = SAMPLES[sample];
  return (
    <div role="region" aria-label="Preview of the widget" className="overflow-hidden rounded-card border border-line-card">
      <div data-sample={sample} style={page} className="flex flex-col gap-4 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <strong style={{ fontSize: 18 }}>Jane Doe</strong>
          <span className="flex items-center gap-4 text-sm">
            <a href="#sample-about" tabIndex={-1} onClick={(event) => event.preventDefault()} style={{ color: link }}>
              About
            </a>
            <button type="button" tabIndex={-1} style={{ ...button, border: 0, padding: "6px 14px", fontSize: 14 }}>
              Contact
            </button>
          </span>
        </div>
        <p className="max-w-prose text-sm">A sample site, to show how the widget sits on a page like yours.</p>
        <div id={MOUNT_ID} />
      </div>
    </div>
  );
}
