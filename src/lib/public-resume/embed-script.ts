import { MAX_POSTING_CHARACTERS } from "@/lib/ai/tasks/prompt-parts";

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
`.trim();

/**
 * Builds the self-contained, zero-dependency browser embed script (#21, ADR-0009).
 * Uses Shadow DOM, CSS custom properties (`--dossier-*`), and safe DOM APIs only.
 */
export function buildEmbedScript(fallbackOrigin: string): string {
  const normalizedFallback = fallbackOrigin.replace(/\/+$/, "");

  return `(function () {
  "use strict";

  var FALLBACK_ORIGIN = ${jsonForScript(normalizedFallback)};
  var MAX_CHARS = ${jsonForScript(MAX_POSTING_CHARACTERS)};
  var PRIVACY_NOTICE = ${jsonForScript(PRIVACY_NOTICE)};
  var STYLES = ${jsonForScript(EMBED_STYLES)};
  var ACCEPTED_FILES = ".pdf,.docx,.txt,.md";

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
  var tailorUrl = apiOrigin + "/api/public/tailor";

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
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
    initWidget(root);
  }

  function initWidget(root) {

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
      text: label || "Download latest resume (PDF)"
    });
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
    children.push(el("div", { className: "da-actions" }, [latestLinkButton(resumeUrl, "Download latest resume (PDF)")]));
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
      panel.appendChild(
        el("div", { className: "da-actions" }, [
          el("a", {
            className: "da-btn da-btn-primary",
            href: downloadUrl,
            target: "_blank",
            rel: "noopener noreferrer",
            text: "Download tailored resume (PDF)"
          })
        ])
      );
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

  var widget = el("div", { className: "da-widget" }, [
    el("div", { className: "da-header" }, [
      el("div", null, [
        el("h2", { className: "da-title", text: "Resume" }),
        el("p", { className: "da-subtitle", text: "Download the latest version or tailor it to a job posting." })
      ]),
      latestLinkButton(latestResumeUrl, "Download latest resume (PDF)")
    ]),
    form,
    statusEl
  ]);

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
