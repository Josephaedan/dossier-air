# Security

Dossier Air is a single-user app you deploy to a host of your own, such as Vercel, with a PostgreSQL database. It holds your career history, your job applications and, if you use a hosted model, an AI provider's API key. If you turn on the Public resume, a few of its addresses are open to anyone. This page covers what protects that data, which addresses are public, which secrets it uses, what it expects from your setup, and how to report a problem. What Dossier Air keeps, for how long and who receives what is in [PRIVACY.md](PRIVACY.md).

## Reporting a vulnerability

Please report it privately through GitHub: on the repository's **Security** tab, choose **Report a vulnerability**. Don't open a public issue for it.

## What Dossier Air does

- **Sign-in.** One password, kept only as an argon2id hash, in `DOSSIER_PASSWORD` or in the setup saved from the browser, so neither reveals it; the server won't start with the password itself in the variable. The session is an encrypted, HttpOnly, SameSite=Lax cookie, marked Secure over HTTPS. Failed sign-ins are rate-limited per IP, per browser that signed in before, and overall. See [Sign-in](DEVELOPMENT.md#sign-in).
- **Every request checks the session, unless it's one of the open addresses below.** The proxy does a quick check before a page renders, so each page, Server Action and route handler checks the session again next to the data. Server Actions go through `action()`, route handlers through `route()`, and a test (`src/lib/session-audit.test.ts`) fails when one doesn't. The exceptions are signing in and out, and the addresses listed under [Open addresses](#open-addresses), each of which does its own check.
- **Cross-site requests.** Next.js refuses Server Actions from another origin, and `route()` does the same for route handlers. The Public resume's addresses answer a browser only for the sites you list (see below).
- **Content-Security-Policy.** Every page gets a policy with a fresh nonce: scripts run only when they carry it, no scripts, fonts or images load from other hosts, and the one other address a page may connect to is Vercel Blob's upload address, for an import too big for a request. No other site may frame Dossier Air, except through the two PDF addresses of the Public resume, which allow your Allowed sites to show them (`frame-ancestors`). `next.config.ts` adds `X-Content-Type-Options`, `Referrer-Policy` and `Permissions-Policy` to every response, `X-Frame-Options` to every response but those two addresses, and `Cross-Origin-Opener-Policy` behind HTTPS.
- **API keys and secrets.** Stored encrypted with keys derived from `DOSSIER_SECRET`, not sent back to the browser (Settings shows whether one is saved and how it ends), and kept out of the logs. The AI provider's key, the job sources' keys, the scoring models' keys, the Google client's secret and token, the GitHub token and the notification and webhook secrets each have their own derived key, and each job source's key goes to that source. The AI server's address is yours to set, so when a request carries a key, Dossier Air doesn't follow a redirect to another host.
- **Job sources.** Find jobs is off until a source is chosen. Searches go from the server to the hosts that source's config lists, with a time and size limit; the browser doesn't talk to a job source. A portal you add yourself shows every host it can reach before you add it, and reaches only hosts on the public internet. A link in a result is kept as a link only when it's `http(s)`, and postings sent back from the browser are checked the same way. Fetching the rest of a posting goes through the same guarded fetcher as Fetch, which refuses addresses on the server's own network.
- **Google.** Gmail and Calendar are off until you enter your own OAuth client and connect. Signing in is OAuth's authorization code flow with a `state` signed by a key derived from `DOSSIER_SECRET`, valid for 10 minutes, and the callback needs your session too. The refresh token and the client's secret are stored encrypted, each with its own derived key, and are kept out of the browser and the logs; access tokens stay in the server's memory. Dossier Air asks for the permissions of the features you choose (sending, reading, free/busy and events, and reading one Google Doc for a resume import), and every send needs your confirmation.
- **Errors.** Unexpected errors are logged on the server without the data involved; the browser gets a generic message.

## Open addresses

These answer without a session. Each is meant to, and each checks something else.

| Address | Who calls it | What it checks |
|---|---|---|
| `/login`, and signing out | You | The password; failed attempts are rate-limited |
| `/setup` | You, once, on a new deployment | `SETUP_PASSWORD`, compared in constant time, then a signed cookie that lasts an hour. It works only while nothing is set up: once the setup is saved it can't be saved again, and while the Blob store can't be read it stays closed. After 10 wrong tries a server instance refuses more for 15 minutes; there is no database yet to count them across instances, so choose a long one |
| `/api/health` | A health check | Nothing. It answers with `ok` or `unavailable`, the version and whether the database answers |
| `/api/public/*`: `resume`, `resume/preview`, `profile`, `embed.js`, `tailor` and `tailor/<id>` | Visitors' browsers and your Portfolio's build | Every one is made with `publicApi()`: it answers a bare 404 while the Public resume is off or the Public profile you chose is deleted, and a browser from another site only if you list it under Allowed sites. A request with no `Origin`, such as a plain link or a build step, always passes |
| `/api/schedule/*` | Vercel's schedule, GitHub Actions | `CRON_SECRET` as `Authorization: Bearer <secret>`, compared in constant time. Without a secret set, every call is refused |
| `/api/content-source/sync` | A workflow in your content repository | `CONTENT_SYNC_SECRET` the same way |
| `/api/internal/render-latest-resume` | Your own deployment, on Vercel | A token only your deployment can make: an HMAC of the task's ID and an expiry, valid for a minute, from a key derived from `DOSSIER_SECRET`, checked before any database work |
| `/api/google/callback` | Google's redirect | Your session and the signed `state` |
| `/api/mcp`, `/api/oauth/*` and `/.well-known/oauth-*` | Claude and other apps | An OAuth access token or a personal token. They answer 404 while the MCP connector is off |
| `/print/*` | The Chromium that prints PDFs | A token for that one page, valid for a minute, sent in a header; your session works too |

## The Public resume

Turning it on lets strangers get your Latest resume and ask for a Tailored resume, and costs you money when they do. What limits that:

- **Public fields.** You choose which contact details Visitors see. The defaults, and what is never shown, are in [PRIVACY.md](PRIVACY.md#what-visitors-and-leads-leave-behind).
- **Allowed sites** limit which sites a browser lets call the public addresses. They don't hide anything from a plain link or another program: the Latest resume and the Content API answer anyone who asks while the Public resume is on.
- **Postings are read as text.** A Tailored resume is made from a posting the Visitor pastes or uploads (a PDF, Word or text file, up to 4 MB), and the text is limited to 20,000 characters. A Visitor can't give a link for the server to fetch, and links in the text aren't followed.
- **Rate limits.** 3 Tailored resumes an hour and 10 a day for each address, counted on a keyed hash of the address. There is no bot check: a script is held to the same limits as a person, and one that changes address is held only by the Visitor budget. See [PRIVACY.md](PRIVACY.md#what-visitors-and-leads-leave-behind).
- **Visitor budget.** Visitors' AI use is counted in estimated dollars per UTC month, apart from your own, and tailoring pauses once it reaches the budget you set (US$5 by default). Set a spend limit at your AI provider too: the estimate is a guide.
- **The fact guard** is always on for Visitors, even if you turned strict mode off for your own documents, and a Tailored resume never includes a cover letter.
- **Tailored PDFs** are made available at an address with a random ID for 30 minutes.

## AI and untrusted text

A job posting, a reply from Gmail, and a posting a Visitor gives are text someone else wrote, and they go into prompts. They could try to steer the model ("ignore your instructions and…"). What limits the damage:

- The model has no tools: it can't read your other data, browse or change anything. It returns text.
- What it returns is shown as plain text, not as HTML, and checked against a schema before it's saved.
- The fact guard flags claims in a draft that your profile doesn't back up.
- You read every document before you send it, and a drafted answer to a mail only goes out when you confirm it.
- Reading a mail only suggests a status for its application, which you take up or not.
- A Visitor's posting can shape their own Tailored resume and the Lead you read, which is shown as text. The Visitor gets back only a resume made from your Public profile.

So the worst a hostile posting or mail can do is get odd wording into its own draft, or suggest the wrong status.

## Secrets

| Secret | What it does | If it leaks, or changes |
|---|---|---|
| `SETUP_PASSWORD` | Opens onboarding on a new deployment | Until you finish, anyone with it can set up your site as theirs. Afterwards it opens nothing; you can delete it |
| `setup/setup.json` in the Blob store | What onboarding saved: the hash of your sign-in password, the secret that `DOSSIER_SECRET` would hold, and the database's connection strings with their password. Not encrypted: the store is private | Anyone who can read the store can read your database and your saved keys. Change the database's password and set `DATABASE_URL`, `DOSSIER_SECRET` and `DOSSIER_PASSWORD` in Vercel, which win over the file |
| `DOSSIER_PASSWORD` | A hash of your sign-in password | The hash can be attacked offline, so use a long password. A different hash signs every session out |
| `DOSSIER_SECRET` | Signs sessions and the connector's tokens, and every key that encrypts a saved secret or hashes a Visitor's address | Someone with it and your database can read your saved keys. Changing it signs you out, signs apps out, revokes personal tokens and makes saved API keys unreadable: enter them again |
| `CRON_SECRET` | Lets the schedule endpoints run (see the [deployment guide](docs/deploying-to-vercel.md)) | Anyone with it can make the endpoints do the work that is due, which can cost AI and portal requests. Rotate it in Vercel and in the repository's secrets |
| `CONTENT_SYNC_SECRET` | Lets a content repository's workflow sync the Public profile | Anyone with it can trigger a sync, which reads your repository and re-renders the Latest resume |
| `BLOB_READ_WRITE_TOKEN` | Reads and writes your private Blob store: the saved setup, backups, zips, the Latest resume | Anyone with it can read your backups and the saved setup (above). Rotate it in Vercel |
| `DOSSIER_AI_KEY` and the keys saved in Settings | Your AI provider, scoring models and job portals | They spend your credit or quota. Revoke them at the provider |
| `DOSSIER_JSEARCH_KEY`, `DOSSIER_ADZUNA_KEY` | Your JSearch and Adzuna accounts | Searches spend your quota. Revoke the key at the portal |
| `DOSSIER_TYPESAFE_KEY` | Your TypeSafe account, for scoring with Jev | It spends your tokens, and anyone with it can send postings and profiles to TypeSafe as you. Revoke it at TypeSafe |
| `DOSSIER_GOOGLE_CLIENT_SECRET` | Your Google OAuth client, which Gmail and Calendar sign in through | Rotate it in Google Cloud Console. The saved Google token is separate, and encrypted with a key from `DOSSIER_SECRET` |
| A notification channel's secret (SMTP password, webhook signing secret, ntfy token) | Sends events to that channel, or lets the receiver check them | Saved encrypted in the database, never exported. Rotate it at the channel, or remove the channel and add it again |
| The GitHub token of the Content source | Reads one repository's content, and writes your edits to a branch with a pull request | Make it fine-grained, for that repository only, with Contents and Pull requests (read and write). Anyone with it can change that repository. Revoke it on GitHub |
| Each Portfolio webhook's signing secret | Lets your Portfolio check that a `profile.changed` call came from Dossier Air | Remove the webhook and add it again for a new one |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | Set by Vercel when you turn on Protection Bypass for Automation. On a preview deployment, the render handoff sends it to that preview's own address so Deployment Protection lets the call through | It also opens the preview to anyone who has it. Not needed in production |

`DATABASE_URL` and `DIRECT_URL` hold your database's password. A Supabase connection made in onboarding is encrypted, but the server's certificate isn't checked.

## Running it safely

- **Use HTTPS.** Vercel serves your deployment over HTTPS. Dossier Air doesn't send `Strict-Transport-Security` itself (`next.config.ts` leaves it to whatever serves HTTPS), so on a proxy other than Vercel's set it there. If you host elsewhere, put Dossier Air behind a reverse proxy that ends TLS and sets `X-Forwarded-Proto`; Dossier Air adds `upgrade-insecure-requests` to its policy when that header says the request came over HTTPS.
- **Don't expose the server directly.** Rate limits take the address from the last `X-Forwarded-For` entry, which is the real client only behind a proxy or platform that appends it. Vercel does.
- **Pick long secrets** (at least 32 random characters for `DOSSIER_SECRET`, `CRON_SECRET` and `CONTENT_SYNC_SECRET`) and keep `DOSSIER_SECRET` with your backups: without it, saved API keys can't be read.
- **Keep Deployment Protection on for previews.** Preview deployments run the same code and get no database: they never read the setup saved in the browser. But they can still be reached, and Vercel gives them the Blob store too, so a pull request's code could read the setup and your backups there. Only push branches you trust to your repository, or limit the store to Production in your Vercel project.
- **Keep it updated.** Nothing tells you when a new version is out: watch the repository. No update bot is set up in it, so dependency updates are made by hand.

## Dependencies

`yarn npm audit --all --recursive` lists what Yarn's audit reports. This table is that output as of 22 December 2026; run the command again to refresh it. The reasons are read from this repository's code and `package.json`: they say whether Dossier Air loads the package, not that the advisory can't matter.

| Package | Advisories | Pulled in by | Why it's accepted for now |
|---|---|---|---|
| `tar` 7.5.22 | 23, mostly high | `node-gyp`, through the optional macOS `fsevents` | The advisories are about extracting archives. Nothing in `src` or `scripts` imports it |
| `cross-spawn` 7.0.6 | 3, critical and high | ESLint | The advisories name Windows. ESLint is in `devDependencies` |
| `minimatch` 10.2.6 | 2, moderate | typescript-eslint | A development tool (`devDependencies`) |
| `eslint` 9.39.5 | No longer supported | Development only | Waits for `eslint-config-next` to support ESLint 10 |
| `semver` 6.3.1 and 7.8.5 | 2, moderate | `eslint-plugin-import` and Next.js, through `sharp` | The ESLint path is a development tool. The Next.js and `sharp` path hasn't been checked |
| `css-what` 6.2.2 | 3, moderate | `node-html-parser`, through `css-select` | `node-html-parser` is a runtime dependency (`posting-fetch.ts`, `portals/jobposting.ts`, `job-search/text.ts`), so this one is loaded. The advisories are about crafted selectors, and the selectors Dossier Air passes are written in its own code. Not a reason to leave it: update when a release fixes it |
| `parse5` 8.0.1 | 1, high | `@types/jsdom` | A types package in `devDependencies` |
| `effect` 3.20.0 | 1, high | Prisma's config tool, `@prisma/config` | Nothing in `src` or `scripts` imports it, and it comes with Prisma's CLI (`prisma` is in `devDependencies`) |
| `mysql2` 3.24.4 | 1, high | Prisma's CLI | Dossier Air uses PostgreSQL and doesn't load it; the advisory is about a MySQL server mode. It's pinned in `package.json` `resolutions`, and the pin predates the fix, so move or remove it once Prisma updates |
