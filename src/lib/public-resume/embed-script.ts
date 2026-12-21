import { MAX_POSTING_CHARACTERS } from "@/lib/ai/tasks/posting-limit";

import { DEFAULT_EMBED_APPEARANCE, scriptAppearance, type EmbedAppearance } from "./embed-appearance";

/** Public path where the deployment serves the embed script. */
export const EMBED_SCRIPT_PATH = "/api/public/embed.js";

/** Required privacy notice shown visibly under the posting form (#21). */
export const PRIVACY_NOTICE =
  "Your job posting is shared with the resume owner so they know who is hiring. No personal details or IP address are stored.";

/** Escapes a value as a JS literal safe inside inline or external `<script>` tags. */
function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * The Dossier Air mark, as in src/app/icon.svg (a test keeps them the same):
 * Dossier's "D" with a cloud over its bottom right. The script draws it with
 * createElementNS, so it never goes through innerHTML.
 */
const BRAND_LOGO = {
  glyphTransform: "matrix(0.02844 0 0 -0.02844 10.214 51.200)",
  glyph:
    "M1179.8 691.9Q1179.8 974 1032.5 1107.7Q885.3 1241.3 625.7 1241.3H354.9L338.3 1350H674.8Q936.6 1350 1111 1279.8Q1285.4 1209.6 1372.4 1068.2Q1459.5 926.8 1459.5 714.2Q1459.5 486.8 1357.2 327.4Q1254.8 168 1077.9 84Q900.9 0 678.3 0H338.3L354.9 108.7H646.1Q807.3 108.7 927.1 168.3Q1047 227.8 1113.4 356.5Q1179.8 485.1 1179.8 691.9ZM72.3 0V41L223.4 95.9V1254.2L72.3 1308.9V1350H489.4V0Z",
  cloud: "M39.7 56.1A4.5 4.5 0 0 1 39.25 47.1A6.75 6.75 0 0 1 51.85 44.85A5.67 5.67 0 0 1 54.1 56.1Z",
} as const;

/** What "Match my site" falls back to when the page gives nothing it can use. */
const MATCH_FALLBACKS = {
  accent: DEFAULT_EMBED_APPEARANCE.accent,
  background: DEFAULT_EMBED_APPEARANCE.background,
  text: DEFAULT_EMBED_APPEARANCE.text,
  /** Text for a dark page whose own text colour can't be used. */
  lightText: "#f3f4f6",
} as const;

const EMBED_STYLES = `
:host {
  display: block;
  font-family: var(--dossier-font, inherit);
  color: var(--dossier-text, #1a1a18);
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.da-widget {
  font-family: var(--dossier-font, inherit);
  background: var(--dossier-bg, #ffffff);
  color: var(--dossier-text, #1a1a18);
  border: 1px solid var(--dossier-border, #deded9);
  border-radius: var(--dossier-radius, 10px);
  padding: 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
  max-width: 44rem;
}

.da-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding-bottom: 1rem;
  border-bottom: 1px solid var(--dossier-border, #deded9);
}

.da-title {
  margin: 0;
  font-size: 1.125rem;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.da-subtitle {
  margin: 0.15rem 0 0;
  font-size: 0.875rem;
  color: var(--dossier-muted, #5c5c56);
}

.da-form {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.da-label-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
}

.da-label {
  font-size: 0.875rem;
  font-weight: 600;
}

.da-count {
  font-size: 0.75rem;
  color: var(--dossier-muted, #5c5c56);
  font-variant-numeric: tabular-nums;
}

.da-textarea {
  width: 100%;
  min-height: 8.5rem;
  resize: vertical;
  padding: 0.7rem 0.85rem;
  font-family: inherit;
  font-size: 0.9375rem;
  line-height: 1.45;
  color: var(--dossier-text, #1a1a18);
  background: var(--dossier-surface, #f7f7f5);
  border: 1px solid var(--dossier-border, #deded9);
  border-radius: calc(var(--dossier-radius, 10px) * 0.7);
}

.da-textarea:focus {
  outline: 2px solid var(--dossier-accent, #1f4e5f);
  outline-offset: 1px;
}

.da-textarea:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.da-upload-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
}

.da-file-label {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.45rem 0.8rem;
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--dossier-text, #1a1a18);
  background: var(--dossier-surface, #f7f7f5);
  border: 1px solid var(--dossier-border, #deded9);
  border-radius: calc(var(--dossier-radius, 10px) * 0.7);
  cursor: pointer;
}

.da-file-label:hover {
  border-color: var(--dossier-accent, #1f4e5f);
}

.da-file-input {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.da-file-input:focus + .da-file-label {
  outline: 2px solid var(--dossier-accent, #1f4e5f);
  outline-offset: 1px;
}

.da-file-hint {
  font-size: 0.75rem;
  color: var(--dossier-muted, #5c5c56);
}

.da-file-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  max-width: 100%;
  padding: 0.3rem 0.65rem;
  font-size: 0.8125rem;
  background: var(--dossier-surface, #f7f7f5);
  border: 1px solid var(--dossier-border, #deded9);
  border-radius: 999px;
}

.da-file-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 16rem;
}

.da-file-remove {
  appearance: none;
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--dossier-accent, #1f4e5f);
  cursor: pointer;
  text-decoration: underline;
}

.da-privacy {
  margin: 0;
  font-size: 0.75rem;
  color: var(--dossier-muted, #5c5c56);
}

.da-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
}

.da-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  padding: 0.6rem 1.05rem;
  font-family: inherit;
  font-size: 0.875rem;
  font-weight: 600;
  line-height: 1.2;
  text-decoration: none;
  border-radius: calc(var(--dossier-radius, 10px) * 0.7);
  border: 1px solid transparent;
  cursor: pointer;
}

.da-btn:focus-visible {
  outline: 2px solid var(--dossier-accent, #1f4e5f);
  outline-offset: 2px;
}

.da-btn-primary {
  background: var(--dossier-accent, #1f4e5f);
  color: var(--dossier-accent-text, #ffffff);
}

.da-btn-primary:hover:not(:disabled) {
  filter: brightness(1.06);
}

.da-btn-primary:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.da-btn-secondary {
  background: var(--dossier-surface, #f7f7f5);
  color: var(--dossier-text, #1a1a18);
  border-color: var(--dossier-border, #deded9);
}

.da-btn-secondary:hover {
  border-color: var(--dossier-accent, #1f4e5f);
}

.da-latest {
  display: flex;
}

.da-latest[hidden] {
  display: none;
}

.da-thumb {
  display: block;
  width: min(100%, 13rem);
  overflow: hidden;
  background: #ffffff;
  border: 1px solid var(--dossier-border, #deded9);
  border-radius: calc(var(--dossier-radius, 10px) * 0.6);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.14);
}

.da-thumb:hover {
  border-color: var(--dossier-accent, #1f4e5f);
}

.da-thumb:focus-visible {
  outline: 2px solid var(--dossier-accent, #1f4e5f);
  outline-offset: 2px;
}

.da-thumb-img {
  display: block;
  width: 100%;
  height: auto;
}

.da-frame {
  display: block;
  width: 100%;
  height: min(70vh, 42rem);
  background: var(--dossier-surface, #f7f7f5);
  border: 1px solid var(--dossier-border, #deded9);
  border-radius: calc(var(--dossier-radius, 10px) * 0.6);
}

.da-status {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
}

.da-status:empty {
  display: none;
}

.da-panel {
  border: 1px solid var(--dossier-border, #deded9);
  border-radius: calc(var(--dossier-radius, 10px) * 0.8);
  background: var(--dossier-surface, #f7f7f5);
  padding: 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.da-panel-error {
  border-color: #c94a4a;
  border-left-width: 4px;
  background: var(--dossier-surface, #f7f7f5);
  background: color-mix(in srgb, #c94a4a 10%, var(--dossier-surface, #f7f7f5));
  color: var(--dossier-text, #1a1a18);
}

.da-panel-warning {
  border-color: #b7791f;
  border-left-width: 4px;
  background: var(--dossier-surface, #f7f7f5);
  background: color-mix(in srgb, #b7791f 12%, var(--dossier-surface, #f7f7f5));
  color: var(--dossier-text, #1a1a18);
}

.da-panel-title {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 600;
}

.da-panel-text {
  margin: 0;
  font-size: 0.875rem;
}

.da-progress {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  font-size: 0.875rem;
  font-weight: 500;
}

.da-spinner {
  width: 0.95rem;
  height: 0.95rem;
  border-radius: 50%;
  border: 2px solid var(--dossier-border, #deded9);
  border-top-color: var(--dossier-accent, #1f4e5f);
  animation: da-spin 0.8s linear infinite;
  flex: 0 0 auto;
}

@keyframes da-spin {
  to {
    transform: rotate(360deg);
  }
}

.da-match-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
}

.da-band {
  display: inline-block;
  padding: 0.15rem 0.55rem;
  border-radius: 999px;
  background: var(--dossier-accent, #1f4e5f);
  color: var(--dossier-accent-text, #ffffff);
  font-size: 0.75rem;
  font-weight: 600;
}

.da-score {
  font-size: 0.8125rem;
  color: var(--dossier-muted, #5c5c56);
  font-variant-numeric: tabular-nums;
}

.da-group-title {
  margin: 0 0 0.3rem;
  font-size: 0.8125rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--dossier-muted, #5c5c56);
}

.da-list {
  margin: 0;
  padding-left: 1.15rem;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  font-size: 0.875rem;
}

.da-note {
  display: block;
  font-size: 0.8125rem;
  color: var(--dossier-muted, #5c5c56);
}

.da-tag {
  display: inline-block;
  margin-left: 0.35rem;
  padding: 0.05rem 0.4rem;
  font-size: 0.6875rem;
  font-weight: 600;
  border-radius: 999px;
  border: 1px solid var(--dossier-border, #deded9);
  color: var(--dossier-muted, #5c5c56);
  vertical-align: middle;
}

.da-summary-text {
  margin: 0;
  font-size: 0.875rem;
  white-space: pre-wrap;
}

.da-footer {
  display: flex;
  justify-content: flex-end;
  margin-top: -0.35rem;
}

.da-brand {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.75rem;
  line-height: 1;
  color: var(--dossier-muted, #5c5c56);
}

.da-logo {
  width: 1rem;
  height: 1rem;
  flex: 0 0 auto;
}

.da-logo-tile {
  fill: currentColor;
}

.da-logo-glyph {
  fill: var(--dossier-bg, #ffffff);
}

.da-logo-cloud {
  fill: var(--dossier-bg, #ffffff);
  stroke: currentColor;
}
`.trim();

/**
 * Builds the self-contained, zero-dependency browser embed script (#21, ADR-0009).
 * Uses Shadow DOM, CSS custom properties (`--dossier-*`), and safe DOM APIs only.
 *
 * `appearance` is the Owner's saved look ("Match my site" unless they chose
 * Custom). It goes in as data, checked here again whoever passes it, and the
 * script sets it with `style.setProperty`; nothing is ever built as CSS text.
 * `preview` makes the widget send nothing: the Embed page's live preview.
 */
export function buildEmbedScript(fallbackOrigin: string, appearance: EmbedAppearance = DEFAULT_EMBED_APPEARANCE, { preview = false }: { preview?: boolean } = {}): string {
  const normalizedFallback = fallbackOrigin.replace(/\/+$/, "");

  return `(function () {
  "use strict";

  var FALLBACK_ORIGIN = ${jsonForScript(normalizedFallback)};
  var MAX_CHARS = ${jsonForScript(MAX_POSTING_CHARACTERS)};
  var PRIVACY_NOTICE = ${jsonForScript(PRIVACY_NOTICE)};
  var STYLES = ${jsonForScript(EMBED_STYLES)};
  var ACCEPTED_FILES = ".pdf,.docx,.txt,.md";
  var APPEARANCE = ${jsonForScript(scriptAppearance(appearance))};
  var PREVIEW = ${preview ? "true" : "false"};
  var FALLBACKS = ${jsonForScript(MATCH_FALLBACKS)};
  var LOGO = ${jsonForScript(BRAND_LOGO)};

  var script = document.currentScript;
  var apiOrigin = FALLBACK_ORIGIN;
  if (script && script.src) {
    try {
      apiOrigin = new URL(script.src, window.location.href).origin;
    } catch (_err) {
      apiOrigin = FALLBACK_ORIGIN;
    }
  }

  var latestResumeUrl = apiOrigin + "/api/public/resume";
  var latestPreviewUrl = apiOrigin + "/api/public/resume/preview";
  var tailorUrl = apiOrigin + "/api/public/tailor";

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  // ── Appearance ──────────────────────────────────────────────────────────
  // "Match my site" reads the page's computed styles; "Custom" is the Owner's
  // choices. Either way the result is a few --dossier-* values set with
  // style.setProperty on the widget, never text built into a stylesheet. A
  // --dossier-* variable the page sets itself always wins.

  function makeColor(r, g, b, a) {
    return { r: r, g: g, b: b, a: a };
  }

  function clampChannel(n) {
    return Math.max(0, Math.min(255, Math.round(n)));
  }

  function tokenNumber(token, full) {
    var percent = token.charAt(token.length - 1) === "%";
    var n = parseFloat(percent ? token.slice(0, -1) : token);
    if (!isFinite(n)) return NaN;
    return percent ? (n / 100) * full : n;
  }

  /** #rgb, #rrggbb, rgb(), rgba() and color(srgb …); anything else is null. */
  function parseColor(value) {
    if (typeof value !== "string") return null;
    var v = value.trim().toLowerCase();
    if (v === "transparent") return makeColor(0, 0, 0, 0);
    if (v.charAt(0) === "#") {
      var digits = v.slice(1);
      if (!/^[0-9a-f]+$/.test(digits) || (digits.length !== 3 && digits.length !== 6)) return null;
      if (digits.length === 3) digits = digits.charAt(0) + digits.charAt(0) + digits.charAt(1) + digits.charAt(1) + digits.charAt(2) + digits.charAt(2);
      return makeColor(parseInt(digits.slice(0, 2), 16), parseInt(digits.slice(2, 4), 16), parseInt(digits.slice(4, 6), 16), 1);
    }
    var isRgb = v.indexOf("rgb") === 0;
    var isSrgb = v.indexOf("color(srgb") === 0;
    var open = v.indexOf("(");
    var close = v.lastIndexOf(")");
    if ((!isRgb && !isSrgb) || open < 0 || close < open) return null;
    var parts = v.slice(open + 1, close).split("/").join(" ").split(",").join(" ").split(" ").filter(Boolean);
    if (isSrgb && parts.shift() !== "srgb") return null;
    if (parts.length < 3 || parts.length > 4) return null;
    var full = isSrgb ? 1 : 255;
    var scale = isSrgb ? 255 : 1;
    var r = tokenNumber(parts[0], full) * scale;
    var g = tokenNumber(parts[1], full) * scale;
    var b = tokenNumber(parts[2], full) * scale;
    var a = parts.length === 4 ? tokenNumber(parts[3], 1) : 1;
    if (isNaN(r) || isNaN(g) || isNaN(b) || isNaN(a)) return null;
    return makeColor(clampChannel(r), clampChannel(g), clampChannel(b), Math.max(0, Math.min(1, a)));
  }

  /** parseColor, then the browser's own canvas for what it can't read (oklch(), lab(), named colours…). */
  function resolveColor(value) {
    var parsed = parseColor(value);
    if (parsed || typeof value !== "string" || !value.trim()) return parsed;
    try {
      var ctx = document.createElement("canvas").getContext("2d");
      if (!ctx) return null;
      // A colour the canvas doesn't understand leaves the last one set, so ask twice.
      ctx.fillStyle = "#000000";
      ctx.fillStyle = value;
      var onDark = ctx.fillStyle;
      ctx.fillStyle = "#ffffff";
      ctx.fillStyle = value;
      return onDark === ctx.fillStyle ? parseColor(onDark) : null;
    } catch (_err) {
      return null;
    }
  }

  function toHex(color) {
    function two(n) {
      var h = clampChannel(n).toString(16);
      return h.length === 1 ? "0" + h : h;
    }
    return "#" + two(color.r) + two(color.g) + two(color.b);
  }

  function channelLight(n) {
    var c = n / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function luminance(color) {
    return 0.2126 * channelLight(color.r) + 0.7152 * channelLight(color.g) + 0.0722 * channelLight(color.b);
  }

  function contrast(a, b) {
    var la = luminance(a);
    var lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  function mixColors(from, to, amount) {
    return makeColor(
      clampChannel(from.r + (to.r - from.r) * amount),
      clampChannel(from.g + (to.g - from.g) * amount),
      clampChannel(from.b + (to.b - from.b) * amount),
      1
    );
  }

  /** A see-through colour over an opaque one. */
  function blendOver(top, under) {
    return makeColor(
      clampChannel(top.r * top.a + under.r * (1 - top.a)),
      clampChannel(top.g * top.a + under.g * (1 - top.a)),
      clampChannel(top.b * top.a + under.b * (1 - top.a)),
      1
    );
  }

  function chroma(color) {
    return Math.max(color.r, color.g, color.b) - Math.min(color.r, color.g, color.b);
  }

  /** The rest of the palette, worked out from the three colours everything else depends on. */
  function paletteVars(background, text, accent) {
    var surface = mixColors(background, text, 0.05);
    // Muted text sits on the background and on panels (the surface), so it has to read on both.
    var muted = mixColors(background, text, 0.68);
    if (Math.min(contrast(muted, background), contrast(muted, surface)) < 4.5) muted = text;
    return {
      "--dossier-bg": toHex(background),
      "--dossier-text": toHex(text),
      "--dossier-accent": toHex(accent),
      "--dossier-accent-text": contrast(makeColor(255, 255, 255, 1), accent) >= contrast(makeColor(17, 17, 17, 1), accent) ? "#ffffff" : "#111111",
      "--dossier-surface": toHex(surface),
      "--dossier-border": toHex(mixColors(background, text, 0.16)),
      "--dossier-muted": toHex(muted)
    };
  }

  function styleOf(node) {
    try {
      return window.getComputedStyle(node);
    } catch (_err) {
      return null;
    }
  }

  /** A button or link colour that works as an accent: opaque, not grey, and visible on the page. */
  function usableAccent(color, background) {
    return Boolean(color) && color.a >= 0.9 && chroma(color) >= 40 && contrast(color, background) >= 2;
  }

  /** The nearest primary button's colour (else link colour) around the widget, looking further out until one is found. */
  function findAccent(host, background) {
    for (var scope = host.parentElement; scope; scope = scope.parentElement) {
      var nodes = scope.querySelectorAll("button, input[type=submit], [role=button], a[href]");
      var link = null;
      var scanned = 0;
      for (var i = 0; i < nodes.length && scanned < 40; i++) {
        var node = nodes[i];
        if (host.contains(node)) continue;
        scanned += 1;
        var style = styleOf(node);
        if (!style) continue;
        var fill = resolveColor(style.backgroundColor);
        if (usableAccent(fill, background)) {
          var radius = parseFloat(style.borderTopLeftRadius);
          return { color: fill, radius: isFinite(radius) && radius >= 0 && radius <= 24 ? radius : null };
        }
        if (!link && node.tagName === "A") {
          var ink = resolveColor(style.color);
          if (usableAccent(ink, background)) link = { color: ink, radius: null };
        }
      }
      if (link) return link;
    }
    return null;
  }

  /** What the page around the widget looks like; each part is null when it can't be told. */
  function readHostLook(host) {
    var look = { font: null, text: null, background: null, accent: null, radius: null };
    var own = styleOf(host);
    if (own) {
      var family = typeof own.fontFamily === "string" ? own.fontFamily.trim() : "";
      if (family) look.font = family;
      var ink = resolveColor(own.color);
      if (ink && ink.a > 0) look.text = ink;
    }
    var layers = [];
    var solid = null;
    for (var node = host; node && !solid; node = node.parentElement) {
      var style = styleOf(node);
      var fill = style ? resolveColor(style.backgroundColor) : null;
      if (!fill || fill.a <= 0) continue;
      if (fill.a >= 0.99) solid = fill;
      else layers.push(fill);
    }
    if (solid || layers.length > 0) {
      var behind = solid || parseColor(FALLBACKS.background);
      for (var i = layers.length - 1; i >= 0; i--) behind = blendOver(layers[i], behind);
      look.background = behind;
    }
    var accent = findAccent(host, look.background || parseColor(FALLBACKS.background));
    if (accent) {
      look.accent = accent.color;
      look.radius = accent.radius;
    }
    return look;
  }

  function matchVars(host) {
    var look = readHostLook(host);
    var background = look.background || parseColor(FALLBACKS.background);
    var text = look.text ? (look.text.a < 1 ? blendOver(look.text, background) : look.text) : parseColor(FALLBACKS.text);
    if (contrast(text, background) < 4.5) {
      var dark = parseColor(FALLBACKS.text);
      var light = parseColor(FALLBACKS.lightText);
      text = contrast(dark, background) >= contrast(light, background) ? dark : light;
    }
    var accent = look.accent;
    if (!accent) {
      accent = parseColor(FALLBACKS.accent);
      if (contrast(accent, background) < 3) accent = text;
    }
    var vars = paletteVars(background, text, accent);
    if (look.font) vars["--dossier-font"] = look.font;
    if (look.radius !== null) vars["--dossier-radius"] = look.radius + "px";
    return vars;
  }

  function customVars(appearance) {
    var vars = paletteVars(parseColor(appearance.background), parseColor(appearance.text), parseColor(appearance.accent));
    if (appearance.fontStack) vars["--dossier-font"] = appearance.fontStack;
    vars["--dossier-radius"] = appearance.radius + "px";
    return vars;
  }

  /** The --dossier-* values to set on the widget: the appearance, less any the host page sets itself. */
  function appearanceVars(host) {
    var vars = APPEARANCE.mode === "custom" ? customVars(APPEARANCE) : matchVars(host);
    var page = styleOf(host);
    var result = {};
    for (var name in vars) {
      if (!Object.prototype.hasOwnProperty.call(vars, name)) continue;
      var own = page ? page.getPropertyValue(name) : "";
      if (own && own.trim()) continue;
      result[name] = vars[name];
    }
    return result;
  }

  function mount() {
    var host = null;
    var targetSelector = script && script.getAttribute ? script.getAttribute("data-target") : null;
    if (targetSelector) {
      host = document.querySelector(targetSelector);
    }
    if (!host) {
      host = document.createElement("div");
      host.className = "dossier-air-embed";
      if (script && script.parentNode && script.parentNode !== document.head) {
        script.parentNode.insertBefore(host, script.nextSibling);
      } else if (document.body) {
        document.body.appendChild(host);
      } else {
        document.documentElement.appendChild(host);
      }
    }

    var root = host.shadowRoot ? host.shadowRoot : host.attachShadow({ mode: "open" });
    clearNode(root);
    // Read the page before anything of the widget's own is attached to it.
    initWidget(root, appearanceVars(host));
  }

  function initWidget(root, vars) {

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      for (var key in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, key)) continue;
        var val = attrs[key];
        if (val === undefined || val === null || val === false) continue;
        if (key === "text") {
          node.textContent = String(val);
        } else if (key === "className") {
          node.className = String(val);
        } else if (val === true) {
          node.setAttribute(key, "");
        } else {
          node.setAttribute(key, String(val));
        }
      }
    }
    if (children) {
      for (var i = 0; i < children.length; i++) {
        var child = children[i];
        if (child === undefined || child === null || child === false) continue;
        node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
      }
    }
    return node;
  }

  function safeUrl(raw, fallback) {
    if (typeof raw !== "string" || !raw.trim()) return fallback;
    try {
      var parsed = new URL(raw, apiOrigin + "/");
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.href;
      }
    } catch (_err) {
      return fallback;
    }
    return fallback;
  }

  function formatNumber(n) {
    try {
      return Number(n).toLocaleString("en-US");
    } catch (_err) {
      return String(n);
    }
  }

  function formatRetry(seconds) {
    var secs = Number(seconds);
    if (!isFinite(secs) || secs <= 0) return "";
    if (secs < 60) {
      var roundedSecs = Math.ceil(secs);
      return "Try again in " + roundedSecs + " " + (roundedSecs === 1 ? "second." : "seconds.");
    }
    if (secs < 3600) {
      var mins = Math.ceil(secs / 60);
      return "Try again in " + mins + " " + (mins === 1 ? "minute." : "minutes.");
    }
    var hours = Math.ceil(secs / 3600);
    return "Try again in " + hours + " " + (hours === 1 ? "hour." : "hours.");
  }

  function formatResetDate(raw) {
    if (typeof raw !== "string" || !raw.trim()) return "";
    var date = new Date(raw);
    if (isNaN(date.getTime())) return "";
    try {
      return "Resets " + date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) + ".";
    } catch (_err) {
      return "Resets " + date.toISOString().slice(0, 10) + ".";
    }
  }

  function latestLinkButton(url, label) {
    return el("a", {
      className: "da-btn da-btn-secondary",
      href: safeUrl(url, latestResumeUrl),
      target: "_blank",
      rel: "noopener noreferrer",
      text: label || "View latest resume (PDF)"
    });
  }

  // ── Preview ─────────────────────────────────────────────────────────────
  // The thumbnail works everywhere; showing the PDF itself in an iframe only
  // where the browser can. Phones and tablets can't: Android Chrome shows
  // nothing in a frame and iOS only its first page, so there the thumbnail
  // (and the button) open the PDF in a new tab. The screen's main input being
  // a touch screen is what tells them apart, whatever the screen's width.

  function canPreviewPdf() {
    try {
      if (typeof window.matchMedia !== "function") return false;
      if (window.matchMedia("(pointer: coarse)").matches) return false;
      // A frame needs room: in a narrow window the PDF viewer's own controls fill it.
      if (!window.matchMedia("(min-width: 600px)").matches) return false;
      // Browsers without a PDF viewer (or with it turned off) turn a framed PDF into a download.
      // Where the browser doesn't say (older Firefox and Safari), it has one.
      return navigator.pdfViewerEnabled !== false;
    } catch (_err) {
      return false;
    }
  }

  var previewCount = 0;

  /**
   * A "Preview" button and the panel its iframe opens in, for a PDF on this
   * deployment (the only address its answers let sites frame), or null where
   * the browser can't show one. The frame only exists while it's open, so
   * nothing loads until a Visitor asks. onToggle runs after it opens or closes.
   */
  function previewToggle(url, frameTitle, onToggle) {
    var target = safeUrl(url, "");
    if (!target || !canPreviewPdf()) return null;
    var framed;
    try {
      framed = new URL(target);
    } catch (_err) {
      return null;
    }
    if (framed.origin !== apiOrigin) return null;
    framed.hash = "view=FitH";
    previewCount += 1;
    var panel = el("div", { className: "da-preview", id: "da-preview-" + previewCount, hidden: true });
    var button = el("button", {
      type: "button",
      className: "da-btn da-btn-secondary",
      "aria-expanded": "false",
      "aria-controls": panel.id,
      text: "Preview"
    });
    var toggle = { button: button, panel: panel, open: false };
    button.addEventListener("click", function () {
      toggle.open = !toggle.open;
      clearNode(panel);
      if (toggle.open) panel.appendChild(el("iframe", { className: "da-frame", src: framed.href, title: frameTitle }));
      panel.hidden = !toggle.open;
      button.setAttribute("aria-expanded", toggle.open ? "true" : "false");
      button.textContent = toggle.open ? "Hide preview" : "Preview";
      if (onToggle) onToggle();
    });
    return toggle;
  }

  function renderError(message) {
    clearNode(statusEl);
    statusEl.appendChild(
      el("div", { className: "da-panel da-panel-error", role: "alert" }, [
        el("p", { className: "da-panel-text", text: message })
      ])
    );
  }

  function renderWarningPanel(title, message, extraText, resumeUrl) {
    clearNode(statusEl);
    var children = [
      el("p", { className: "da-panel-title", text: title }),
      el("p", { className: "da-panel-text", text: message })
    ];
    if (extraText) children.push(el("p", { className: "da-panel-text", text: extraText }));
    children.push(el("div", { className: "da-actions" }, [latestLinkButton(resumeUrl, "View latest resume (PDF)")]));
    statusEl.appendChild(el("div", { className: "da-panel da-panel-warning", role: "alert" }, children));
  }

  function renderPaused(data) {
    var message = data && typeof data.error === "string" && data.error.trim()
      ? data.error
      : "The monthly budget for tailored resumes has been reached.";
    renderWarningPanel(
      "Tailoring is paused for now",
      message,
      formatResetDate(data && data.resetsAt),
      data && data.latestResumeUrl
    );
  }

  function renderRateLimited(data, retryAfterHeader) {
    var message = data && typeof data.error === "string" && data.error.trim()
      ? data.error
      : "Too many tailoring requests right now.";
    var seconds = data && data.retryAfterSeconds != null ? data.retryAfterSeconds : retryAfterHeader;
    renderWarningPanel(
      "Rate limit reached",
      message,
      formatRetry(seconds),
      latestResumeUrl
    );
  }

  function renderProgress(label) {
    clearNode(statusEl);
    statusEl.appendChild(
      el("div", { className: "da-panel" }, [
        el("div", { className: "da-progress" }, [
          el("span", { className: "da-spinner", "aria-hidden": "true" }),
          el("span", { text: label || "Working on your resume…" })
        ])
      ])
    );
  }

  function renderMatchList(title, items) {
    var list = el("ul", { className: "da-list" });
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (!item || typeof item.requirement !== "string") continue;
      var li = el("li", null, [document.createTextNode(item.requirement)]);
      if (item.mustHave === true) {
        li.appendChild(el("span", { className: "da-tag", text: "Must-have" }));
      }
      if (typeof item.note === "string" && item.note.trim()) {
        li.appendChild(el("span", { className: "da-note", text: item.note }));
      }
      list.appendChild(li);
    }
    return el("div", null, [
      el("h4", { className: "da-group-title", text: title }),
      list
    ]);
  }

  function renderResult(result) {
    clearNode(statusEl);
    if (!result || typeof result !== "object") {
      renderError("Unexpected response from the resume service.");
      return;
    }
    var panel = el("div", { className: "da-panel" });
    var downloadUrl = safeUrl(result.pdfUrl, "");
    if (downloadUrl) {
      var tailoredPreview = previewToggle(downloadUrl, "Tailored resume (PDF preview)");
      panel.appendChild(
        el("div", { className: "da-actions" }, [
          el("a", {
            className: "da-btn da-btn-primary",
            href: downloadUrl,
            target: "_blank",
            rel: "noopener noreferrer",
            text: "View tailored resume (PDF)"
          }),
          tailoredPreview && tailoredPreview.button
        ])
      );
      if (tailoredPreview) panel.appendChild(tailoredPreview.panel);
    }

    var notes = result.matchNotes && typeof result.matchNotes === "object" ? result.matchNotes : null;
    if (notes) {
      var head = el("div", { className: "da-match-head" });
      if (typeof notes.band === "string" && notes.band.trim()) {
        head.appendChild(el("span", { className: "da-band", text: notes.band }));
      }
      if (typeof notes.total === "number" && notes.total > 0 && typeof notes.hit === "number") {
        head.appendChild(el("span", { className: "da-score", text: notes.hit + " / " + notes.total + " requirements met" }));
      }
      panel.appendChild(el("h3", { className: "da-panel-title", text: "Match notes" }));
      if (head.firstChild) panel.appendChild(head);
      var met = Array.isArray(notes.met) ? notes.met : [];
      var gaps = Array.isArray(notes.gaps) ? notes.gaps : [];
      if (met.length > 0) panel.appendChild(renderMatchList("Met", met));
      if (gaps.length > 0) panel.appendChild(renderMatchList("Gaps", gaps));
    }

    if (typeof result.summary === "string" && result.summary.trim()) {
      panel.appendChild(
        el("div", null, [
          el("h4", { className: "da-group-title", text: "Summary" }),
          el("p", { className: "da-summary-text", text: result.summary })
        ])
      );
    }

    if (Array.isArray(result.unverified) && result.unverified.length > 0) {
      var unverifiedList = el("ul", { className: "da-list" });
      for (var i = 0; i < result.unverified.length; i++) {
        var entry = result.unverified[i];
        if (!entry || !Array.isArray(entry.facts) || entry.facts.length === 0) continue;
        var label = typeof entry.label === "string" && entry.label.trim() ? entry.label + ": " : "";
        unverifiedList.appendChild(el("li", { text: label + entry.facts.join(", ") }));
      }
      if (unverifiedList.firstChild) {
        panel.appendChild(
          el("div", null, [
            el("h4", { className: "da-group-title", text: "Notes to double-check" }),
            unverifiedList
          ])
        );
      }
    }

    statusEl.appendChild(panel);
  }

  var sawTerminalEvent = false;

  function handleSseEvent(eventName, rawData) {
    var payload = null;
    try {
      payload = JSON.parse(rawData);
    } catch (_err) {
      return;
    }
    if (eventName === "progress") {
      renderProgress(payload && payload.label);
    } else if (eventName === "result") {
      sawTerminalEvent = true;
      renderResult(payload);
    } else if (eventName === "error") {
      sawTerminalEvent = true;
      if (payload && payload.kind === "paused") {
        renderPaused(payload);
      } else if (payload && payload.kind === "rate-limit") {
        renderRateLimited(payload, null);
      } else {
        renderError(payload && typeof payload.error === "string" && payload.error.trim()
          ? payload.error
          : "Something went wrong while tailoring your resume.");
      }
    }
  }

  function dispatchFrame(frame) {
    var lines = frame.split("\\n");
    var eventName = "message";
    var dataLines = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (!line || line.charAt(0) === ":") continue;
      if (line.indexOf("event:") === 0) {
        eventName = line.slice(6).replace(/^ /, "").trim() || "message";
      } else if (line.indexOf("data:") === 0) {
        dataLines.push(line.slice(5).replace(/^ /, ""));
      }
    }
    if (dataLines.length > 0) {
      handleSseEvent(eventName, dataLines.join("\\n"));
    }
  }

  function consumeSseBuffer(buffer, flush) {
    var normalized = buffer.replace(/\\r\\n/g, "\\n").replace(/\\r/g, "\\n");
    var sepIndex;
    while ((sepIndex = normalized.indexOf("\\n\\n")) !== -1) {
      var frame = normalized.slice(0, sepIndex);
      normalized = normalized.slice(sepIndex + 2);
      if (frame.trim()) dispatchFrame(frame);
    }
    if (flush && normalized.trim()) {
      dispatchFrame(normalized);
      normalized = "";
    }
    return normalized;
  }

  function readSseResponse(response) {
    sawTerminalEvent = false;
    var finish = function () {
      if (!sawTerminalEvent) {
        renderError("The tailoring stream ended before finishing. Please try again.");
      }
    };
    if (response.body && typeof response.body.getReader === "function") {
      var reader = response.body.getReader();
      var decoder = typeof TextDecoder === "function" ? new TextDecoder() : null;
      var buffer = "";
      function pump() {
        return reader.read().then(function (chunk) {
          if (chunk.done) {
            if (decoder) buffer += decoder.decode();
            consumeSseBuffer(buffer, true);
            finish();
            return;
          }
          buffer += decoder ? decoder.decode(chunk.value, { stream: true }) : String(chunk.value || "");
          buffer = consumeSseBuffer(buffer, false);
          return pump();
        });
      }
      return pump();
    }
    return response.text().then(function (text) {
      consumeSseBuffer(text, true);
      finish();
    });
  }

  function parseJsonSafe(response) {
    return response.text().then(function (text) {
      if (!text) return null;
      try {
        return JSON.parse(text);
      } catch (_err) {
        return null;
      }
    });
  }

  function fallbackErrorForStatus(status) {
    if (status === 403) return "This site isn't allowed to call the Public resume. Add this site to Allowed sites in Settings.";
    if (status === 404) return "The Public resume isn't turned on right now.";
    if (status === 413) return "That file is too large.";
    if (status === 400) return "Please check your job posting and try again.";
    return "Something went wrong. Please try again later.";
  }

  var styleEl = document.createElement("style");
  styleEl.textContent = STYLES;
  root.appendChild(styleEl);

  var uid = "da-" + Math.random().toString(36).slice(2, 9);
  var textareaId = uid + "-posting";
  var fileInputId = uid + "-file";

  var selectedFile = null;
  var busy = false;

  var countEl = el("span", { className: "da-count", text: "0 / " + formatNumber(MAX_CHARS) });
  var textarea = el("textarea", {
    id: textareaId,
    className: "da-textarea",
    placeholder: "Paste the job posting text here…",
    maxlength: String(MAX_CHARS)
  });

  var fileInput = el("input", {
    id: fileInputId,
    className: "da-file-input",
    type: "file",
    accept: ACCEPTED_FILES
  });

  var fileChipWrap = el("span");
  var fileHintEl = el("span", { className: "da-file-hint", text: "PDF, DOCX, TXT, or MD" });
  var submitBtn = el("button", { type: "submit", className: "da-btn da-btn-primary", text: "Tailor resume" });
  var statusEl = el("div", { className: "da-status", "aria-live": "polite", "data-da-status": "" });

  function updateCount() {
    countEl.textContent = formatNumber(textarea.value.length) + " / " + formatNumber(MAX_CHARS);
  }

  function renderFileChip() {
    clearNode(fileChipWrap);
    textarea.disabled = busy || Boolean(selectedFile);
    fileHintEl.textContent = selectedFile
      ? "The uploaded file will be used instead of pasted text."
      : "PDF, DOCX, TXT, or MD";
    if (!selectedFile) return;
    var removeBtn = el("button", { type: "button", className: "da-file-remove", text: "Remove" });
    removeBtn.addEventListener("click", function () {
      selectedFile = null;
      fileInput.value = "";
      renderFileChip();
    });
    fileChipWrap.appendChild(
      el("span", { className: "da-file-chip" }, [
        el("span", { className: "da-file-name", text: selectedFile.name }),
        removeBtn
      ])
    );
  }

  function setBusy(next) {
    busy = next;
    submitBtn.disabled = next;
    submitBtn.textContent = next ? "Tailoring…" : "Tailor resume";
    textarea.disabled = next || Boolean(selectedFile);
    fileInput.disabled = next;
  }

  textarea.addEventListener("input", updateCount);

  fileInput.addEventListener("change", function () {
    selectedFile = fileInput.files && fileInput.files.length > 0 ? fileInput.files[0] : null;
    renderFileChip();
  });

  var form = el("form", { className: "da-form", novalidate: true }, [
    el("div", { className: "da-label-row" }, [
      el("label", { className: "da-label", "for": textareaId, text: "Tailor for a role" }),
      countEl
    ]),
    textarea,
    el("div", { className: "da-upload-row" }, [
      fileInput,
      el("label", { className: "da-file-label", "for": fileInputId, text: "Upload posting" }),
      fileHintEl,
      fileChipWrap
    ]),
    el("p", { className: "da-privacy", text: PRIVACY_NOTICE }),
    el("div", { className: "da-actions" }, [submitBtn])
  ]);

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    if (busy) return;
    var posting = textarea.value.trim();
    if (!selectedFile && !posting) {
      renderError("Paste a job posting or upload a file to tailor this resume.");
      return;
    }
    if (PREVIEW) {
      // The Embed page's preview: look at it, but send nothing.
      clearNode(statusEl);
      statusEl.appendChild(
        el("div", { className: "da-panel", role: "status" }, [
          el("p", { className: "da-panel-text", text: "This is a preview. Nothing is sent." })
        ])
      );
      return;
    }

    var fetchOptions;
    if (selectedFile) {
      var formData = new FormData();
      formData.append("file", selectedFile);
      fetchOptions = { method: "POST", body: formData };
    } else {
      fetchOptions = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ posting: posting })
      };
    }

    setBusy(true);
    renderProgress("Sending posting…");

    fetch(tailorUrl, fetchOptions)
      .then(function (response) {
        if (!response.ok) {
          var retryHeader = response.headers ? response.headers.get("retry-after") : null;
          return parseJsonSafe(response).then(function (data) {
            if (response.status === 503 && data && (data.paused === true || data.kind === "paused")) {
              renderPaused(data);
            } else if (response.status === 429 || (data && data.kind === "rate-limit")) {
              renderRateLimited(data, retryHeader);
            } else if (data && typeof data.error === "string" && data.error.trim()) {
              renderError(data.error);
            } else {
              renderError(fallbackErrorForStatus(response.status));
            }
          });
        }
        var contentType = response.headers ? (response.headers.get("content-type") || "") : "";
        if (contentType.toLowerCase().indexOf("text/event-stream") === -1) {
          renderError("Unexpected response from the resume service. Expected an event stream.");
          return;
        }
        return readSseResponse(response);
      })
      .catch(function () {
        renderError("Couldn't reach the resume service. Check your connection or confirm this site is in Allowed sites.");
      })
      .then(function () {
        setBusy(false);
      });
  });

  function svgNode(tag, attrs) {
    var node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (var key in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, key)) node.setAttribute(key, attrs[key]);
    }
    return node;
  }

  function brandFooter() {
    var logo = svgNode("svg", { "class": "da-logo", viewBox: "0 0 64 64", "aria-hidden": "true", focusable: "false" });
    logo.appendChild(svgNode("rect", { "class": "da-logo-tile", width: "64", height: "64", rx: "14.08" }));
    logo.appendChild(svgNode("path", { "class": "da-logo-glyph", transform: LOGO.glyphTransform, d: LOGO.glyph }));
    logo.appendChild(svgNode("path", { "class": "da-logo-cloud", "stroke-width": "5", "stroke-linejoin": "round", "paint-order": "stroke", d: LOGO.cloud }));
    return el("div", { className: "da-footer" }, [
      el("span", { className: "da-brand" }, [logo, el("span", { text: "Dossier Air\\u2122" })])
    ]);
  }

  // The first page of the Latest resume, shown once its picture has loaded; if it
  // can't (still being prepared, or gone) it's dropped and the button is all there is.
  var thumbImage = el("img", { className: "da-thumb-img", src: latestPreviewUrl, alt: "First page of the latest resume" });
  var thumbCard = el("div", { className: "da-latest", hidden: true }, [
    el("a", { className: "da-thumb", href: latestResumeUrl, target: "_blank", rel: "noopener noreferrer" }, [thumbImage])
  ]);
  var thumbLoaded = false;
  var latestPreview = previewToggle(latestResumeUrl, "Latest resume (PDF preview)", function () {
    syncThumb();
  });

  function syncThumb() {
    thumbCard.hidden = !thumbLoaded || (latestPreview !== null && latestPreview.open);
  }

  thumbImage.addEventListener("load", function () {
    thumbLoaded = true;
    syncThumb();
  });
  thumbImage.addEventListener("error", function () {
    thumbLoaded = false;
    if (thumbCard.parentNode) thumbCard.parentNode.removeChild(thumbCard);
  });

  var widget = el("div", { className: "da-widget" }, [
    el("div", { className: "da-header" }, [
      el("div", null, [
        el("h2", { className: "da-title", text: "Resume" }),
        el("p", { className: "da-subtitle", text: "View the latest version or tailor it to a job posting." })
      ]),
      el("div", { className: "da-actions" }, [latestLinkButton(latestResumeUrl, "View latest resume (PDF)"), latestPreview && latestPreview.button])
    ]),
    thumbCard,
    latestPreview && latestPreview.panel,
    form,
    statusEl,
    brandFooter()
  ]);

  for (var varName in vars) {
    if (Object.prototype.hasOwnProperty.call(vars, varName)) widget.style.setProperty(varName, vars[varName]);
  }

  root.appendChild(widget);
  }

  if (script && script.parentNode === document.head && !document.body) {
    document.addEventListener("DOMContentLoaded", mount, { once: true });
  } else {
    mount();
  }
})();
`;
}
