# Embedding the Public resume

Drop a single `<script>` tag into any site (Astro, Hugo, Next.js, or plain HTML) to render your **Public resume** there: a **Latest resume** download button, a posting box with file upload, live tailoring progress, **Match notes**, the tailored PDF download, and clear messages for rate limits and a paused **Visitor budget**.

See [ADR-0009](adr/0009-public-resume-api-shape.md) for why the embed calls Dossier Air directly from the browser.

## Quick start

1. In Dossier Air, open **Settings → Public resume** and turn **Let Visitors get your resume** on.
2. Add your site's origin (for example `https://me.example` or `http://localhost:4321`) under **Allowed sites**.
3. Copy the snippet from **Embed on your site** and paste it where you want the widget to appear:

```html
<script src="https://dossier.example/api/public/embed.js" async></script>
```

The script has no dependencies and renders inside an open Shadow DOM (`<div class="dossier-air-embed">`), so its styles won't leak into your site and your site's styles won't break the widget. It derives the API origin automatically from the `<script>` tag's `src` URL.

See [examples/embed-sample.html](examples/embed-sample.html) for a complete standalone static HTML page.

## Mounting into a specific element

By default, the embed inserts its container immediately after the `<script>` tag. To mount inside a specific element instead, pass a CSS selector in `data-target`:

```html
<section id="resume-widget"></section>
<script
  src="https://dossier.example/api/public/embed.js"
  data-target="#resume-widget"
  async
></script>
```

## Allowed sites (CORS)

Cross-origin browser requests are allowed only for origins listed in **Settings → Public resume → Allowed sites**. If the host page's origin is missing from that list, requests receive `403 Forbidden` and the embed displays a clear error message.

Plain links to `/api/public/resume` do not require an Allowed sites entry.

## Styling with CSS variables

Style the widget to match your host page by setting any of these custom properties on a parent element, `:root`, or the target element itself:

| Variable | Default | Controls |
| --- | --- | --- |
| `--dossier-font` | `inherit` | Font family inside the widget (inherits your page font by default) |
| `--dossier-bg` | `#ffffff` | Outer widget background |
| `--dossier-surface` | `#f7f7f5` | Surface background for inputs, secondary buttons, and result panels |
| `--dossier-text` | `#1a1a18` | Primary text color |
| `--dossier-muted` | `#5c5c56` | Secondary text, hints, character counter, and privacy notice |
| `--dossier-accent` | `#1f4e5f` | Primary button, match band pill, spinner, and focus outline color |
| `--dossier-accent-text` | `#ffffff` | Text color on `--dossier-accent` backgrounds |
| `--dossier-border` | `#deded9` | Borders and dividers |
| `--dossier-radius` | `10px` | Corner radius for the widget container and controls |

Example theme matching a dark portfolio:

```css
#resume-widget {
  --dossier-font: "Inter", system-ui, sans-serif;
  --dossier-bg: #111318;
  --dossier-surface: #1b1f27;
  --dossier-text: #f3f4f6;
  --dossier-muted: #9ca3af;
  --dossier-accent: #38bdf8;
  --dossier-accent-text: #082f49;
  --dossier-border: #2d3340;
  --dossier-radius: 12px;
}
```

## Endpoints and response handling

The embed calls two public endpoints on the script's origin:

- `GET /api/public/resume` — opened from the **Latest resume** button (`target="_blank" rel="noopener noreferrer"`).
- `POST /api/public/tailor` — called when the Visitor submits the form:
  - Pasted text sends `Content-Type: application/json` with `{ "posting": "..." }` (up to 20,000 characters).
  - Uploaded files (`.pdf`, `.docx`, `.txt`, `.md`) send `FormData` with field name `file`.

Responses handled by the embed:

- **SSE `event: progress`** (`{ step, label }`) — updates the live progress indicator while tailoring runs.
- **SSE `event: result`** (`{ pdfUrl, matchNotes, headline, summary, unverified }`) — renders the **Download tailored resume (PDF)** button, **Match notes** (`band`, `hit / total`, **Met** and **Gaps** lists), the rewritten summary when present, and any unverified notes to double-check.
- **SSE `event: error`** (`{ error, kind }`) — shows a clear error alert (or the paused / rate-limit state when `kind` is `"paused"` or `"rate-limit"`).
- **`503` paused budget** (`{ paused: true, kind: "paused", error, latestResumeUrl, resetsAt }`) — shows a paused notice with the reset date (when supplied) and a prominent link to the **Latest resume**.
- **`429` rate limit** (`{ error, kind: "rate-limit", retryAfterSeconds }`) — shows a formatted retry message (falling back to the `Retry-After` header) and a link to the **Latest resume**.
- **`400`, `403`, `404`, `413`, `500`** — displays the server's `error` message clearly, or a helpful fallback message.
- **Network / CORS failure** — explains that the resume service couldn't be reached and suggests checking **Allowed sites**.

All server responses are rendered with safe DOM APIs (`textContent`) and validated `http:` / `https:` URLs—never `innerHTML`.

## Privacy notice

Under the posting form, the embed visibly displays:

> Your job posting is shared with the resume owner so they know who is hiring. No personal details or IP address are stored.

## Manual check on a static site

1. Start Dossier Air and turn on **Settings → Public resume**.
2. Serve `docs/examples/embed-sample.html` from a separate local origin (for example `npx serve docs/examples -l 4321`).
3. Add `http://localhost:4321` to **Allowed sites** in Dossier Air.
4. Edit the `src` attribute in the sample page to point at your Dossier Air URL (for example `http://localhost:3000/api/public/embed.js`).
5. Open `http://localhost:4321/embed-sample.html` and verify the **Latest resume** button opens the PDF and tailoring a posting streams progress, **Match notes**, and a tailored PDF download.
