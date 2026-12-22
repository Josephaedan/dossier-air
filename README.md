<p align="center">
  <img src="src/app/icon.svg" alt="" width="80" height="80">
</p>

<h1 align="center">Dossier Air</h1>

> **Dossier Air is a fork of [Dossier](https://github.com/AienTech/dossier)** that runs without a server of your own: it deploys to Vercel (or any Next.js host) with any Postgres. It keeps Dossier's licence (AGPL-3.0) and upstream notices.

<p align="center">
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs">
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white">
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue"></a>
</p>

Dossier Air is a job search app. It keeps your career history in one profile and turns it into a tailored resume and cover letter for each job you apply to: it reads the posting, shows how you match, and tracks every application from draft to offer. Your data lives in your own PostgreSQL database, and you choose the AI model that writes for you.

## Deploying

Dossier Air is designed to deploy to Vercel with a Postgres database. The button below clones this repository into your Vercel account, creates its file storage and asks for one thing: a temporary password of at least 12 characters. Open the site once it's deployed, enter that password, paste the connection string of your database (Neon, Supabase or any other Postgres) and choose the password you'll sign in with. The [deployment guide](docs/deploying-to-vercel.md) covers each step, the daily schedules and the optional settings.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FJosephaedan%2Fdossier-air&project-name=dossier-air&repository-name=dossier-air&env=SETUP_PASSWORD&envDescription=A%20temporary%20password%20of%20at%20least%2012%20characters.%20You%20enter%20it%20once%2C%20to%20set%20up%20your%20site.&stores=%5B%7B%22type%22%3A%22blob%22%2C%22access%22%3A%22private%22%7D%5D&envLink=https%3A%2F%2Fgithub.com%2FJosephaedan%2Fdossier-air%2Fblob%2Fmain%2Fdocs%2Fdeploying-to-vercel.md)

### Trade-offs against Dossier

[Dossier](https://github.com/AienTech/dossier) is built to run as one long-lived process on a machine you control. Dossier Air runs on hosting with no machine of its own: requests come and go, there is no disk to keep, and nothing runs between them. That shaped most of the changes below ([ADR-0001](docs/adr/0001-hard-fork-for-vercel.md) explains the fork).

| | You gain | You give up | Decision |
| --- | --- | --- | --- |
| Hosting | One-click deploy to Vercel (or any Next.js host). No server to patch or keep running. | Docker, Compose, CapRover and the desktop app. Only Vercel is tested. | [ADR-0001](docs/adr/0001-hard-fork-for-vercel.md) |
| Database | Any Postgres, such as the Neon or Supabase free tiers. | The single SQLite file install. | [ADR-0004](docs/adr/0004-postgres-only.md) |
| AI | Vercel AI Gateway as the default, with spend budgets. Your own OpenAI, Anthropic or Mistral key still works. | Local models (Ollama, LM Studio). A hosted deployment can't reach a model on your own computer, so your profile and postings leave it for whichever provider you choose. | [ADR-0005](docs/adr/0005-ai-gateway-default-no-local-models.md) |
| Periodic work | No timers to keep alive. Schedules are secret-guarded endpoints that are safe to repeat or skip. | Exact times. On Vercel's Hobby plan, the job agent, inbox and notifications need the GitHub Actions workflow, and runs can be late (see [Schedules](#schedules-the-periodic-work)). | [ADR-0003](docs/adr/0003-github-actions-for-frequent-schedules.md) |
| AI jobs | Jobs finish without a long-lived server. Their state is in the database, so any instance can report it. | Live server-sent progress: the page polls instead. A job that stops making progress is marked failed, and you retry it. There is no durable queue. | [ADR-0006](docs/adr/0006-ai-jobs-in-job-table-with-after.md) |
| PDFs | All sixteen themes and the theme builder work as before, with no Chromium to install. | Speed on a cold start: the first PDF can be slow. Chromium is bundled only with the functions that print, so everything else stays small. | [ADR-0007](docs/adr/0007-serverless-chromium-for-pdfs.md) |
| Files | Backups, PDF zips and large imports survive restarts, in a private Vercel Blob store. | A data directory on disk, and a Blob store you must connect. Requests have a size limit, so large imports upload to Blob first. | [ADR-0008](docs/adr/0008-files-in-private-blob.md) |
| Upstream | A product you can run for free on free tiers. | Upstream releases. Fixes are copied by hand, if at all. | [ADR-0001](docs/adr/0001-hard-fork-for-vercel.md) |

The platforms' limits change, so check the current ones: Vercel's [Functions](https://vercel.com/docs/functions/limitations) and [Cron Jobs](https://vercel.com/docs/cron-jobs/usage-and-pricing), and GitHub's [scheduled workflows](https://docs.github.com/en/actions/using-workflows/disabling-and-enabling-a-workflow).

**Choose the original Dossier if** you want your data and your AI model on your own hardware, a local model, a single-container or SQLite install, the desktop app, or frequent schedules with no GitHub Actions and no paid plan. Also choose it if you'd rather follow upstream releases.

**Choose Dossier Air if** you have no server and don't want one, and a hosted AI provider is fine.

### What changed since the fork

Dossier Air forked from Dossier 1.16.0 (upstream commit `4810ce9`, 13 December 2026). Everything below is relative to that version.

**Added**

- One-click deploy to Vercel, set up in the browser, with a [deployment guide](docs/deploying-to-vercel.md). Migrations run on every production build, and a smoke test checks a live deployment.
- Vercel AI Gateway as an AI provider, and the default.
- Schedule endpoints, Vercel's daily schedule and an optional GitHub Actions workflow (see [Schedules](#schedules-the-periodic-work)).
- A time zone in Settings, so the daily work runs at night where you live.
- A Public resume, off until you turn it on ([embedding guide](docs/embed.md)):
  - Visitors download your Latest resume, rendered ahead of time.
  - Visitors paste or upload a posting (PDF, Word or text) and get a Tailored resume with Match notes, and no cover letter.
  - Per-address rate limits, a posting size limit and a monthly Visitor budget guard it. When the budget is spent, Visitors get the Latest resume instead.
  - Each request leaves a Lead, with a list in the app, a badge for new ones, and one step to turn it into an Application. Leads keep no Visitor data ([ADR-0010](docs/adr/0010-leads-keep-no-visitor-data.md)).
  - An embed script and an Embed page add all of this to any site.
- The Public profile as JSON Resume, and signed "profile changed" webhooks for your Portfolio ([Content API](docs/content-api.md)).
- A Git repository as an optional Content source ([ADR-0002](docs/adr/0002-content-source.md), [format](docs/portfolio-content-format.md)). Connect a repository, import its content with **Sync from portfolio**, or let a push re-sync it through a secret-guarded endpoint and a [sample workflow](docs/examples/sync-portfolio.yml). Edits of synced entries go back as one rolling pull request: merge it to keep them, or close it to turn them down.
- Resume import from a Google Doc, and a preview of what an import would change before you choose Merge or Replace ([how it works](docs/import-diff.md)).

**Changed**

- Renamed to Dossier Air, with a new logo. Upstream's licence, notices and credit are kept.
- Backups, PDF zips and large imports go to private Blob storage, not a data directory.
- PDFs render with a serverless Chromium on Vercel.
- AI jobs keep their state in the database. Pages poll for progress, and stalled jobs are marked failed and can be retried.
- The job agent runs in short steps that each fit a function's time limit.
- Start-up only checks the environment. The data moves it used to make for older data are now a script, `yarn backfill-old-export`, to run once after importing an export from an older Dossier.
- Sign-in blocks lift on their own after at most an hour. Upstream also lifted the block on everyone when the server restarted.

**Removed**

- The desktop app and the marketing site.
- The Dockerfile, the Compose files and the CapRover definition.
- SQLite support.
- Local model providers: Ollama and LM Studio. An OpenAI-compatible address, such as Ollama's cloud, still works if the deployment can reach it.
- The update check, announcements and the usage ping. One call to the upstream project is left: the job portal catalog, read from `api.dossier.aien.me` about once a day while you use the app, and when you open **Browse portals**. It sends nothing about you or your searches.
- The Bundesagentur für Arbeit job portal. JSearch, Adzuna and FreeHire stay.
- Live progress over server-sent events for your own AI jobs (the pages poll). Visitors' tailoring still streams its progress.

Everything else in Dossier 1.16.0 is still here: the profile, resumes and themes, job search, Startups, the job agent, tailored applications and the cover letter, the MCP connector, Gmail and Calendar, and export and import.

## Schedules: the periodic work

Dossier Air runs its periodic work from HTTP endpoints, not from timers: the nightly backup, the job agent's daily run, inbox and reply checks, notifications, Startups' refresh, and the clean-ups of the Archive and of finished jobs. Each endpoint is `/api/schedule/<kind>`; it refuses a call without the `CRON_SECRET` as `Authorization: Bearer <secret>`, and does only what is due, so a call that's late, repeated or missed is harmless. ADR-0003 explains why.

**Vercel** runs the daily schedules declared in `vercel.json`: the nightly backup and Startups' refresh at 02:00 UTC, and the clean-ups of the Archive at 02:15 and of finished jobs at 02:30 UTC. Set `CRON_SECRET` in the project's environment variables, with at least 32 random characters (`openssl rand -base64 32`). Vercel's Hobby plan runs its schedules once a day, so the frequent work needs the GitHub Actions workflow, or Vercel Pro with a higher frequency.

**GitHub Actions** runs `.github/workflows/schedule.yml` every 15 minutes, calling the endpoints. It does nothing, and passes, until two repository secrets exist (**Settings → Secrets and variables → Actions**):

- `DOSSIER_URL`: your deployment's address, e.g. `https://dossier.example.com`, with no path after it.
- `CRON_SECRET`: the same value as the one in Vercel.

Then turn the workflow on under the **Actions** tab if GitHub has left it off. Its runs are listed there, and a failing endpoint fails the run.

Daily work prefers the night in the Owner's time zone (Settings → Data and backups → Your time zone; until you choose one, the browser's). It's also done once a day in any case, a day after the last run, so a deployment with only Vercel's daily schedule, whose calls come at 02:00 UTC, still gets its nightly backup and Startups' refresh whatever the Owner's zone. Scheduled runs can be late under GitHub's load; nothing depends on the exact minute.

**GitHub pauses scheduled workflows after 60 days without repository activity.** When the workflow stops, the frequent work stops with it: the job agent, the inbox and notifications. Push a commit, or press **Run workflow** under the **Actions** tab, to start it again.

## Development

Working on Dossier Air itself: see [DEVELOPMENT.md](DEVELOPMENT.md).

## Security

What protects your data, how to run Dossier Air safely and how to report a problem: see [SECURITY.md](SECURITY.md).

## Credits

Dossier Air is built on [Dossier](https://github.com/AienTech/dossier) by AienTech. Its licence, copyright notices and history are kept as they were upstream.

## License

Dossier Air is free software under the [GNU Affero General Public License v3.0](LICENSE). You may use, change and share it; if you run a changed version for others over a network, you must offer them its source code.
