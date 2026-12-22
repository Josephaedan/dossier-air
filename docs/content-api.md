# Content API (JSON Resume)

Dossier Air serves the **Public profile** as a read-only [JSON Resume v1.0.0](https://jsonresume.org/schema/) document so your **Portfolio** or any static site can build directly from it without an API token.

See [ADR-0002](adr/0002-content-source.md) and [ADR-0009](adr/0009-public-resume-api-shape.md) for the design decisions behind this endpoint. To embed the **Latest resume** button and tailoring widget directly on a page, see [Embedding the Public resume](embed.md).

## Endpoint

```http
GET /api/public/profile
OPTIONS /api/public/profile
```

- **No authentication required** while the **Public resume** is switched on in **Settings → Public resume**.
- **Returns `404 Not Found`** (empty body) while the Public resume is off, or if the chosen Public profile has been deleted.
- **Content type:** `application/json; charset=utf-8`.

## Privacy and Public fields

The endpoint always applies your **Public fields** before serializing the response:

| Setting | When on | When off (default) |
| --- | --- | --- |
| Email address | `basics.email` | Omitted |
| Phone number | `basics.phone` | Omitted |
| Street address | `basics.location.address` | Omitted |
| City and country | `basics.location.city`, `basics.location.countryCode` (or `x-dossier-air.country` when unmapped), `work[].location`, `x-dossier-air.volunteer[].location` | Omitted |
| Links | `basics.url` (first link labelled `Website` or `Portfolio`) and `basics.profiles` | Omitted |

The following are **never** exposed, regardless of Public fields:

- Date of birth (`dob`) and age preference (`showAge`)
- Profile photo (stored as a data URL, not a public link)
- References (other people's contact details)
- "Facts about me" (AI-only notes)
- Certifications, publications, or custom section items with **Show on resumes** turned off
- Sections turned off on the Public profile's resume (`summary`, `experience`, `volunteering`, `projects`, `education`, `certifications`, `publications`, `skills`, `languages`, and `custom:<id>`)
- Linked entry skills when `entrySkills` is off (per-resume override or **Settings → Documents**), or skills omitted by the resume's `skillsOf` selection

Empty optional fields and empty sections are omitted.

## JSON Resume mapping

| Dossier Air | JSON Resume v1.0.0 |
| --- | --- |
| `basics.name` | `basics.name` |
| `basics.headline` | `basics.label` |
| `basics.summary` | `basics.summary` |
| `basics.email`, `phone` | `basics.email`, `basics.phone` (Public fields) |
| `basics.address`, `city`, `country` | `basics.location.address`, `city`, `countryCode` (ISO 3166-1 alpha-2, Public fields) |
| `basics.links` | `basics.url` (first `Website`/`Portfolio` link), `basics.profiles[]` (Public fields) |
| `experience` (`volunteering: false`) | `work[]` (`company` → `name`, `role` → `position`, `location` when Public fields allow it, `descriptor` → `summary`, `bullets` → `highlights`) |
| `experience` (`volunteering: true`) | `volunteer[]` (`company` → `organization`, `role` → `position`, `descriptor` → `summary`, `bullets` → `highlights`) |
| `projects` | `projects[]` (`name`, `link` → `url`, `bullets` → `highlights`, linked skills → `keywords`) |
| `education` | `education[]` (`school` → `institution`, `degree` → `studyType`, dates) |
| `certifications` (`onResumes: true`) | `certificates[]` (`name`, `issuer`, `date`, `url`) |
| `publications` (`onResumes: true`) | `publications[]` (`name` plain-text citation, `url` with bare DOIs normalized to `https://doi.org/...`) |
| `skills` | `skills[]` grouped by `group` (ungrouped skills use `"Skills"`), with `keywords[]` |
| `languages` | `languages[]` (`language`, readable `fluency`) |

Dates are formatted as ISO 8601 (`YYYY` or `YYYY-MM`). Ongoing entries omit `endDate`. Markdown bold/italic markers in bullets, publications, and custom section `LINES` item titles are stripped to plain text. Linked skill names on `work`, `volunteer`, and `projects` are sorted deterministically unless explicitly ordered via `skillsOf`.

## `x-dossier-air` extension

Fields that JSON Resume v1.0.0 does not define go in a single optional top-level extension object, keeping every standard section strictly compliant with the JSON Resume schema. The `x-dossier-air` object is omitted when none of its subfields are populated.

```json
{
  "x-dossier-air": {
    "version": 1,
    "country": "Optional raw country string when no ISO 3166-1 alpha-2 code matched",
    "work": [
      { "index": 0, "skills": ["TypeScript", "PostgreSQL"] }
    ],
    "volunteer": [
      { "index": 0, "location": "Amsterdam", "skills": ["Mentoring"] }
    ],
    "education": [
      { "index": 0, "notes": "Cum laude" }
    ],
    "certificates": [
      { "index": 0, "expiryDate": "2027-05", "credentialId": "LF-123" }
    ],
    "customSections": [
      {
        "title": "Awards",
        "format": "ENTRIES",
        "items": [
          {
            "title": "Hackathon Winner",
            "subtitle": "JSConf",
            "startDate": "2024-06",
            "details": "First place",
            "url": "https://example.com/award"
          }
        ]
      }
    ]
  }
}
```

| Field | Meaning |
| --- | --- |
| `version` | Extension format version (`1`). |
| `country` | Raw country text when it could not be mapped to a two-letter `countryCode`. Still omitted when the `location` Public field is off. |
| `work[]` | Technology/skill links for `work[index]` (array index into the top-level `work` list). |
| `volunteer[]` | Optional `location` (when the `location` Public field is on) and technology/skill links (`skills`) for `volunteer[index]`. |
| `education[]` | Free-text `notes` for `education[index]`. |
| `certificates[]` | Optional `expiryDate` (ISO 8601) and `credentialId` for `certificates[index]`. |
| `customSections[]` | Public custom sections (`ENTRIES`, `LINES`, or `INLINE`) containing only items with **Show on resumes** enabled. |

No internal database IDs are emitted.

## Caching and ETags

Every `200` response includes:

- `Cache-Control: public, max-age=60, stale-while-revalidate=300`
- `ETag`: a strong quoted SHA-256 digest of the serialized JSON body
- `Access-Control-Expose-Headers: ETag` (so browsers on allowed sites can read `ETag`)

The response is deterministic: editing the Public profile or changing Public fields immediately produces a new `ETag`. Sending `If-None-Match` with a matching tag (strong, weak `W/`, comma-separated list, or `*`) returns `304 Not Modified` with an empty body and the same `ETag`, `Cache-Control`, `Vary`, and CORS headers.

## CORS (Allowed sites)

- Requests with **no `Origin` header** (static site builds, scripts, `curl`) are always allowed while the Public resume is on.
- Same-origin browser requests are always allowed.
- Cross-origin browser requests are allowed only for origins listed in **Settings → Public resume → Allowed sites**; other origins receive `403 Forbidden`.
- `200`, `304`, `403`, `204`, and `500` responses include `Vary: Origin`. `404` responses (when the Public resume is off or its profile is gone) have no `Vary: Origin` header.

## Fetching at build time from a static site

### Plain Node script

```ts
// scripts/fetch-profile.ts
import { writeFile } from "node:fs/promises";

const url = `${process.env.DOSSIER_URL}/api/public/profile`;
const response = await fetch(url);
if (!response.ok) {
  throw new Error(`Failed to fetch Public profile: ${response.status} ${response.statusText}`);
}

const profile = await response.json();
await writeFile("src/data/resume.json", JSON.stringify(profile, null, 2));
```

### Astro

```astro
---
// src/pages/index.astro
const response = await fetch(`${import.meta.env.DOSSIER_URL}/api/public/profile`);
if (!response.ok) {
  throw new Error(`Content API returned ${response.status}`);
}
const resume = await response.json();
---

<h1>{resume.basics?.name}</h1>
<p>{resume.basics?.label}</p>
<ul>
  {resume.work?.map((role: { position?: string; name?: string }) => (
    <li>{role.position} — {role.name}</li>
  ))}
</ul>
```

### Next.js (App Router static build or ISR)

```ts
// app/page.tsx
export async function getPublicProfile() {
  const response = await fetch(`${process.env.DOSSIER_URL}/api/public/profile`, {
    next: { revalidate: 300 },
  });
  if (!response.ok) {
    throw new Error(`Content API returned ${response.status}`);
  }
  return response.json();
}
```

## Profile changed webhooks

In **Settings → Public resume → Profile changed webhooks**, you can list up to 10 webhook URLs (for example a Vercel, Netlify, or Cloudflare Pages deploy hook). While the **Public resume** is switched on, whenever the **Public profile** changes — including turning the Public resume on, editing Public profile content, changing which profile is the Public profile, changing Public fields, toggling **Show entry skills**, or changing the Public profile's **Base resume** settings — Dossier Air sends a signed `POST` request to each configured URL. Changes to the **Visitor budget**, **References**, or other private profiles do not trigger webhooks.

Rapid edits are folded together: after the first change, Dossier Air waits a few seconds before sending so editing several bullets triggers one rebuild per URL rather than one per edit. Edits made while a delivery is already in progress queue one follow-up delivery.

### Request format

```http
POST <your webhook URL>
Content-Type: application/json
User-Agent: Dossier/<version>
X-Dossier-Event: profile.changed
X-Dossier-Signature: t=1797865200,v1=<hex-hmac-sha256>
```

```json
{
  "event": "profile.changed",
  "at": "2026-12-21T15:00:00.000Z",
  "profileUrl": "https://dossier.example/api/public/profile"
}
```

- `event`: always `"profile.changed"`.
- `at`: ISO 8601 timestamp when the delivery was prepared.
- `profileUrl`: absolute Content API URL derived from `DOSSIER_PUBLIC_URL` (or the last origin Dossier Air was opened at), or `null` if neither is known.

### Verifying `X-Dossier-Signature`

Portfolio webhooks use the exact same signing scheme as Dossier's notification webhooks:

1. Save the signing secret shown once when you add a webhook URL (stored encrypted in Postgres; never returned again).
2. Parse `t` (Unix seconds) and `v1` (lowercase hex digest) from the `X-Dossier-Signature` header.
3. Compute `HMAC-SHA256(secret, "<t>.<raw request body>")` as lowercase hex.
4. Compare it to `v1` using a constant-time comparison (`crypto.timingSafeEqual`).

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyDossierSignature(secret: string, rawBody: string, header: string): boolean {
  const parts = Object.fromEntries(header.split(",").map((pair) => pair.split("=")));
  if (!parts.t || !parts.v1) return false;
  const expected = createHmac("sha256", secret).update(`${parts.t}.${rawBody}`).digest("hex");
  const actualBuf = Buffer.from(parts.v1, "hex");
  const expectedBuf = Buffer.from(expected, "hex");
  return actualBuf.length === expectedBuf.length && timingSafeEqual(actualBuf, expectedBuf);
}
```

### Failures and retries

Each webhook URL is delivered independently with a 15-second timeout and no redirects followed. A failing webhook never blocks other webhooks. Failures (without exposing the receiver's response body) are shown in **Settings → Public resume** along with the last attempt time, and failed webhooks are automatically retried on the next Public profile change.
