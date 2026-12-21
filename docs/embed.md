# Embedding the Public resume

Drop a single `<script>` tag into any site (Astro, Hugo, Next.js, or plain HTML) to render your **Public resume** there: a **Latest resume** download button, a posting box with file upload, live tailoring progress, **Match notes**, the tailored PDF download, and clear messages for rate limits and a paused **Visitor budget**.

See [ADR-0009](adr/0009-public-resume-api-shape.md) for why the embed calls Dossier Air directly from the browser.

## Quick start

1. In Dossier Air, open **Settings → Public resume** and turn **Let Visitors get your resume** on.
2. Add your site's origin (for example `https://me.example` or `http://localhost:4321`) under **Allowed sites**.
3. Open **Embed** in the sidebar (under **Your profiles**), choose how the widget looks (see [Appearance](#appearance)), then press **Copy snippet** and paste it where you want the widget to appear:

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

## Appearance

The **Embed** page in the sidebar holds the snippet, a reminder of your **Allowed sites**, and the widget's look. If **Public resume** is off, the page says so and links to the setting that turns it on.

Under **Appearance**, **Look** has two modes:

- **Match my site** (the default) reads the page the widget is placed on and takes its look from that.
- **Custom** lets you pick the **Accent**, **Background** and **Text** colours, a **Font** and a **Corner radius**. **Start from Light** and **Start from Dark** fill the colours with a starting point.

The **Preview** below the settings is the real widget, showing your unsaved changes on a light or a dark sample site. It sends nothing: submitting the form there only says it's a preview. Press **Save appearance** to publish. The script is served with a short cache (`max-age=60`) and an `ETag`, so a saved change reaches your site within about a minute.

Appearance is stored on your install and left alone by data export and import. The choices are limited on purpose: colours are hex codes and fonts come from a fixed list (**Inherit from my site**, **System sans-serif**, **Serif** and **Monospace**). The settings reach the script as data, never as CSS text.

### Match my site

When the widget starts, before any of its own styles are added, it reads the computed styles of the page around it:

| Taken from | Used for |
| --- | --- |
| The widget's container: `font-family` | Font |
| The widget's container: `color` | Text colour (swapped for a dark or a light one if it would be hard to read on the background) |
| The nearest ancestor with a solid `background-color` (translucent layers are blended over it) | Widget background |
| The nearest button, then link, up to 40 elements, searching from the widget's own section outward | Accent colour and, from a button, its corner radius (up to 24px) |

Surface, border and muted text are then derived from the background and text, and the text on the accent is chosen for contrast. Modern colour formats (`oklch()`, `color-mix()`) are converted by the browser. If a colour can't be read, the default is used.

### Precedence

1. A `--dossier-*` variable your own page sets always wins, in either mode. It's the way to adjust one value without touching the rest.
2. Then the saved appearance: your **Custom** choices, or what **Match my site** read.
3. Then the built-in defaults.

## Branding

A small, muted **Dossier Air™** mark with the logo sits at the bottom right of the widget. The logo is decorative (`aria-hidden`), and the text carries the name. It can't be turned off from the appearance settings.

## Styling with CSS variables

Style the widget to match your host page by setting any of these custom properties on a parent element, `:root`, or the target element itself:

| Variable | Default | Controls |
| --- | --- | --- |
| `--dossier-font` | page font (**Match my site**) | Font family inside the widget (inherits your page font by default) |
| `--dossier-bg` | `#ffffff` | Outer widget background |
| `--dossier-surface` | `#f7f7f5` | Surface background for inputs, secondary buttons, and result panels |
| `--dossier-text` | `#1a1a18` | Primary text color |
| `--dossier-muted` | `#5c5c56` | Secondary text, hints, character counter, and privacy notice |
| `--dossier-accent` | `#1f4e5f` | Primary button, match band pill, spinner, and focus outline color |
| `--dossier-accent-text` | `#ffffff` | Text color on `--dossier-accent` backgrounds |
| `--dossier-border` | `#deded9` | Borders and dividers |
| `--dossier-radius` | `10px` | Corner radius for the widget container and controls |

The defaults in this table apply to **Custom** with the **Light** starting point; with **Match my site** they come from your page. A variable you set replaces the saved value for that one property.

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
3. Add `http://localhost:4321` to **Allowed sites** in Dossier Air. The sample sets `--dossier-*` variables, which win over the saved appearance; delete that `<style>` block to see **Match my site** or **Custom** instead.
4. Edit the `src` attribute in the sample page to point at your Dossier Air URL (for example `http://localhost:3000/api/public/embed.js`).
5. Open `http://localhost:4321/embed-sample.html` and verify the **Latest resume** button opens the PDF and tailoring a posting streams progress, **Match notes**, and a tailored PDF download.
