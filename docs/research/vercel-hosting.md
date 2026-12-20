# Research: trimming Dossier to a single Next.js app on Vercel

Date: 2026-12-20 · Repo at `4810ce9` (Dossier 1.16.0). No code changed.

> Doc URLs below are the official pages for each topic; they were cited from the
> research agent's knowledge and **not re-fetched in this pass** — re-verify plan
> limits (duration, bundle size, cron frequency) before deciding.

## Summary

| Area | Today | Blocker | Recommended option |
|---|---|---|---|
| PDF rendering | `playwright-core` launches a pooled local Chromium that opens `http://localhost:$PORT` print pages | **High** | `@sparticuz/chromium` + `playwright-core` in a Node function, print page fetched via the deployment's own URL; or an external render service |
| Background work | ~10 in-process `setInterval`/`setTimeout` schedulers started in `instrumentation.ts`; in-memory job queue | **High** | Vercel Cron/Schedules → route handlers; AI jobs via Queues or Workflow (or `after()` for short ones) |
| Database | Prisma 7 with `adapter-pg` **or** `adapter-better-sqlite3`; migrate+seed at container start | Medium | Postgres only (Neon/Supabase/etc. via Marketplace), pooled URL, `prisma migrate deploy` in build step |
| Filesystem | Backups and PDF zips written under `DOSSIER_DATA_DIR` | **High** | Vercel Blob (private) for backups/zips |
| In-memory state | Held PDFs, Google tokens, job-search cache, portal rate-limit, scan locks on `globalThis` | Medium | Move to DB / Blob / Runtime Cache; accept per-instance cache where harmless |
| Auth/env | Stateless JWE cookie (`jose`), env validated at startup | Low | Keep; drop SQLite/data-dir vars; `DOSSIER_PUBLIC_URL` from `VERCEL_PROJECT_PRODUCTION_URL` |
| MCP + OAuth | `/api/mcp` via `createMcpHandler`, OAuth metadata rewrites, Google callback | Low | Works as route handlers; set stable public URL |
| Job SSE | `/api/jobs/[id]/events` streams from in-process listeners | Medium | Poll DB, or stream within function duration limit |
| AI providers | Local Ollama/LM Studio defaults (`localhost:11434`, `host.docker.internal:1234`) | Medium | Hosted providers only (or AI Gateway); remove local option |
| Removable | `desktop/`, `site/`, `docker/`, Dockerfile, compose*, captain-definition, `prisma/sqlite`, `/api/desktop/*` | Low | Delete; fix `generate` script and imports |
| Config | `output: "standalone"`, tracing includes all of playwright-core | Low | Remove standalone; replace tracing include for sparticuz |

## 1. Server-side PDF rendering

**Today.** `src/lib/pdf/render.ts:3` imports `chromium` from `playwright-core`; `render.ts:42-61` launches one shared browser (`--disable-dev-shm-usage`) kept on `globalThis` (`:33-35`), with `MAX_CONCURRENT_RENDERS = 2` (`:21`) and a 5‑min idle close (`:23`, `:76-86`). It opens the app's own print pages at `http://localhost:${PORT}` (`:38-40`), authenticated by a signed print token header (`print-token.ts`). Chromium is installed into the image (`Dockerfile:10`, `:22`, production stage `RUN ... playwright-core/cli.js install --with-deps --only-shell chromium`). `next.config.ts` forces all of `node_modules/playwright-core/**` into tracing. Rendered PDFs are held in an in-memory map for download (`src/lib/pdf/downloads.ts:20-34`, `HOLD_MS` 5 min). There is also a desktop-app print path (`src/lib/pdf/desktop-print.ts`).

**On Vercel.** No system Chromium. Options:
- `@sparticuz/chromium` (brotli-packed Chromium for Lambda-style runtimes) with `playwright-core`'s `chromium.launch({ executablePath: await chromium.executablePath(), args: chromium.args })`. https://github.com/Sparticuz/chromium , https://vercel.com/guides/deploying-puppeteer-with-nextjs-on-vercel . Needs `serverExternalPackages: ["@sparticuz/chromium"]` and the function bundle limit (250 MB uncompressed, https://vercel.com/docs/functions/limitations) — fits, but replace the blanket playwright-core tracing include. Give the PDF route ≥1 GB memory and a `maxDuration` (https://vercel.com/docs/functions/configuring-functions/duration).
- `localhost:$PORT` origin must become the deployment URL (`VERCEL_URL` / public URL), and Deployment Protection must allow the print fetch (bypass token: https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection) — or render from HTML passed via `page.setContent()` instead of navigating.
- Browser pool/idle timer become per-instance; with Fluid Compute instances are reused (https://vercel.com/docs/fluid-compute), so the pool is still useful but not guaranteed.
- Held-PDF map breaks across instances: return the PDF in the same response, or put it in Blob with a short-lived URL.
- Alternatives: hosted browser (Browserless etc.), or non-browser PDF (`@react-pdf/renderer`) — big rewrite, loses preview fidelity (RES‑5/7).

## 2. Background / scheduled work

**Today.** `src/instrumentation.ts` `register()` (Node runtime) runs startup migrations-of-data and starts timers:
- `liftBlockOnEveryone` login-throttle reset on restart; `recoverInterruptedJobs`; `freezeSentApplications`, `keepSentLinksAsAddresses`, `moveJobSettings`, `movePastSearches`, `fillMatchKeys`, `fillCandidateCoverage`, `moveAgentFinds` — one-off data backfills on every boot.
- Timers: `startJobSweep` (`src/lib/jobs/retention.ts:36-42`, setInterval), `startBackupSchedule` (`src/lib/backup-schedule.ts:18` 03:00, `:72-88` setTimeout + catch-up), `startInboxSchedule` (`src/lib/google/sync.ts:266-303`), `startAgentSchedule` (`src/lib/agent/schedule.ts:22` every 15 min, `:78-104`), `startNotificationSchedule` (every minute, `src/lib/notifications/notify.ts`), `startDailyNotificationCheck` (18:00 user zone, `notifications/daily.ts`), `startStartupsSchedule` (`src/lib/startups/schedule.ts:36-42`), `startArchiveSchedule` hourly (`src/lib/archive.ts:71-77`).
- AI jobs: in-process queue on `globalThis` (`src/lib/jobs/runner.ts:66-84`), concurrency 1 local / 3 hosted (`:61-62`); `startJob` writes a DB row then `enqueue`s in memory (`:113-128`). Listeners feed SSE.

**On Vercel.** `instrumentation.ts` `register()` runs per cold instance, not once; timers die when the instance idles (https://nextjs.org/docs/app/guides/instrumentation, https://vercel.com/docs/functions/runtimes/node-js). So:
- Each timer → a secured route triggered by Vercel Cron (`vercel.json` `crons`, `CRON_SECRET` header; https://vercel.com/docs/cron-jobs) or the newer Vercel Schedules. Hobby plan crons are daily-only with loose timing (https://vercel.com/docs/cron-jobs/usage-and-pricing); the every-minute notification and 15‑min agent checks need Pro. Timezone logic ("03:00 server time", "18:00 user zone") must move to UTC cron + in-handler zone check.
- AI jobs: `after()` (https://nextjs.org/docs/app/api-reference/functions/after) is enough for short jobs within `maxDuration` (Fluid default 300 s, Pro up to 800 s). For durable multi-step jobs (job agent daily run, write-application) use Vercel Queues (https://vercel.com/docs/queues) or Workflow (https://vercel.com/docs/workflow) and drive state from the `Job` table, not memory. `recoverInterruptedJobs` semantics change (no "restart").
- One-off backfills → move into Prisma migrations or a one-time script; don't run per cold start.
- In-memory locks (`agent/scan-lock.ts:50`, `google/sync.ts` `inboxRunning`, `announcements/check.ts:83`) → DB advisory locks (`db-lock.ts` already has `pg_advisory_xact_lock`).

## 3. Database

**Today.** `src/lib/database.ts:1-30` picks `PrismaBetterSqlite3` vs pg client from `DATABASE_URL` (`usesSqlite()`, `:19`); two generated clients (`package.json` `generate` builds `prisma/sqlite/schema.prisma` too). `prisma7.config.ts` switches schema and migrations dirs on `file:`. `src/lib/prisma.ts:9-27` lazily creates one client on `globalThis`. `db-lock.ts:12-15` skips locking on SQLite. Migrate + seed run at container start (`Dockerfile` dev CMD; `docker/start.sh`), seed bundled with esbuild.

**On Vercel.** Use a managed Postgres (Marketplace: Neon, Supabase, Prisma Postgres; https://vercel.com/marketplace?category=storage). Use pooled URL for runtime and a direct URL for migrations (https://www.prisma.io/docs/orm/prisma-client/deployment/serverless/deploy-to-vercel). `@prisma/adapter-pg` with small `max` pool per instance, or `@prisma/adapter-neon` for HTTP/WebSocket. Fluid Compute: attach pool cleanup with `attachDatabasePool` from `@vercel/functions` (https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package). Migrations: run `prisma migrate deploy` in the build command (`"vercel-build": "prisma generate && prisma migrate deploy && next build"`) — note preview deployments would migrate the same DB unless branching. Seed: idempotent, run once manually or in build.

**Dropping SQLite removes:** `@prisma/adapter-better-sqlite3`, `better-sqlite3` `dependenciesMeta`, `prisma/sqlite/` (schema, `derive.ts`, migrations + tests), `sqlite-schema` script, the second `prisma generate`, `usesSqlite()` branches (`database.ts`, `db-lock.ts`, env `file:` rule `env.ts:56-63`), the `prisma7.config.ts` switch, Dockerfile/tools install of better-sqlite3. Desktop app is the main SQLite user.

## 4. Filesystem

**Today.** `src/lib/backups.ts:3-45` writes/lists/deletes JSON exports in `DOSSIER_DATA_DIR/backups`; retention from `DOSSIER_BACKUP_RETENTION_DAYS` (`env.ts:65-79`). `src/lib/jobs/zip-pdfs.ts:7-44` writes zips to the data dir, served by `src/app/api/downloads/[id]/route.ts`. `backup-schedule.ts` uses fs. `portals/snapshot.ts`, `portals/write-schema.ts` are dev scripts. Themes are DB rows (`theme-file.ts` is JSON import/export, no disk). Photos are data URLs (`next.config.ts` comment).

**On Vercel.** Only `/tmp` is writable and ephemeral (https://vercel.com/docs/functions/runtimes#file-system-support). Replace with Vercel Blob (`@vercel/blob` `put/list/del`, private access; https://vercel.com/docs/vercel-blob). Backups contain personal data → private store; retention via `list` + `del` in the cron. Zips → Blob with short-lived download, or stream directly. Alternatively, rely on provider DB backups/PITR and drop app backups.

## 5. Auth, secrets, env, single-process assumptions

**Today.** Single-user password: `DOSSIER_PASSWORD` is a hash (`env.ts:32-38`), `DOSSIER_SECRET` ≥ min length (`:40-47`). Sessions are stateless encrypted JWT (`src/lib/auth/session.ts:5-46`, `jose` `EncryptJWT`) — serverless-safe. `checkEnvOnStartup()` in instrumentation. Login throttle is DB-backed (`login-throttle.ts`) but reset "on restart" (instrumentation) — meaningless on serverless; needs a time-based reset. In-memory state: `pdf/downloads.ts:21`, `google/account.ts:110-111` (token cache), `desktop-browser.ts:17`, `job-search/cache.ts:12`, `portals/engine.ts:162` (per-host request spacing) and `:380`, `update-check.ts:83`, `usage-ping.ts:23` (once-per-day guards), `portals/catalog.ts:102`. Most degrade to per-instance caches (fine); the per-host rate limit and once-per-day guards should move to DB or Runtime Cache (https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package#getcache).

Env changes: drop `DOSSIER_DATA_DIR`, `DOSSIER_BACKUP_RETENTION_DAYS` (or reinterpret), SQLite rule; add `BLOB_READ_WRITE_TOKEN`, `CRON_SECRET`, direct DB URL. `TZ` cannot be set on Vercel functions (UTC) — backup "03:00 local" logic depends on it.

## 6. MCP connector and Google OAuth

**Today.** `src/app/api/mcp/route.ts:1-7` uses `createMcpHandler` from `@modelcontextprotocol/server` with OAuth access tokens (`connector/oauth.ts`) or personal tokens. OAuth endpoints `api/oauth/{metadata,protected-resource,register,token}` plus `.well-known` rewrites in `next.config.ts`. Google OAuth `api/google/{connect,callback}`; origin from `DOSSIER_PUBLIC_URL` else request host (`src/lib/google/origin.ts:4-13`, `env.ts:165-166`).

**On Vercel.** Streamable HTTP MCP is a normal route handler (https://vercel.com/docs/mcp/deploy-mcp-servers-to-vercel); set `maxDuration` if any tool calls AI. Fix `DOSSIER_PUBLIC_URL` to the production domain so Google redirect URIs and OAuth issuer metadata are stable (preview URLs differ per deployment). Deployment Protection must not cover `/api/mcp`, `/api/oauth/*`, `/.well-known/*`, `/api/google/callback` for production. The job SSE route `api/jobs/[id]/events/route.ts` relies on in-process listeners (`runner.ts` `listeners`) — with jobs on another instance it must poll the `Job` row; streams are bounded by `maxDuration` (https://vercel.com/docs/functions/streaming-functions).

## 7. AI providers

**Today.** Providers LOCAL / OPENAI / ANTHROPIC (`src/lib/ai/config.ts:28-31`), local default `http://localhost:11434`; LM Studio default `http://host.docker.internal:1234` (`src/lib/ai/provider-options.ts:29-47`); per-provider timeouts (`config.ts:23`), local concurrency 1 (`jobs/runner.ts:61`). Compose offers an Ollama profile.

**On Vercel.** localhost/LAN models are unreachable from Vercel functions. Keep hosted providers (Anthropic default model `claude-sonnet-5-5` already) or route via AI Gateway (https://vercel.com/docs/ai-gateway). A user-exposed Ollama over a tunnel is possible but `private-host.ts` SSRF rules and the setup guide assume local. Long generations must fit `maxDuration` or run under Queues/Workflow.

## 8. Removable pieces and dependents

- `desktop/` (Electron, own package.json/yarn.lock) — app code depends on it via `src/lib/desktop*.ts`, `src/lib/pdf/desktop-print.ts`, `src/app/api/desktop/{sign-in,browser-sign-in,browser-link}`, and UI in `src/app/(app)/layout.tsx`, `sidebar.tsx`, `update-notice.tsx`, `settings/{connector,data,google,agent}-section.tsx`, `settings/page.tsx`. All must be pruned together.
- `site/` (static marketing site, `build.sh`) — no imports from `src/` found.
- `docker/` (`start.sh`, `studio-proxy.mjs`, `bin`), `Dockerfile`, `compose.yml`, `compose.production.yml`, `captain-definition` (CapRover) — only build tooling; `scripts/hash-password.ts` still needed (`hash-password` script) to make `DOSSIER_PASSWORD`.
- `prisma/sqlite/` + scripts `generate`, `sqlite-schema` (see §3).
- e2e: `playwright.config.ts` (`testDir: "e2e"`, `webServer` at `:31`), `playwright.readme.config.ts`, `e2e/fake-*.mts`. Not deploy blockers; keep for CI, but `@playwright/test` stays a devDependency only. `update-check.ts`/announcements/usage-ping refer to releases of the self-hosted product — decide.
- `knip.json` will need updating after deletions.

## 9. Other Vercel issues

- `output: "standalone"` (`next.config.ts`) — unneeded on Vercel; remove.
- `outputFileTracingIncludes: { "/**": [playwright-core/**] }` bloats every function; scope to the PDF route(s) or remove with sparticuz.
- Native deps: `better-sqlite3` (drop), Chromium (sparticuz). `undici`, `pg` fine.
- Headers: fine; COOP keyed on `x-forwarded-proto: https` works on Vercel (always HTTPS). HSTS comment assumes reverse proxy — Vercel adds HSTS on its domains. CSP nonce from `src/proxy.ts` works.
- `logging.serverFunctions: false` keeps passwords out of logs — still relevant with Vercel runtime logs.
- Request body limits: 4.5 MB on functions (https://vercel.com/docs/functions/limitations#request-body-size) — affects `/api/import` (data import) and profile import (`src/lib/import-limits.ts`); large imports may need client upload to Blob.
- Health route `/api/health` is harmless; docker healthchecks go away.
- Licence AGPL-3.0: hosting publicly obliges offering source.

## Open decisions

1. Single-user password model stays, or move to real auth (multi-user/hosted)?
2. PDFs: sparticuz Chromium in-function vs external render service vs non-browser renderer?
3. Plan tier: Hobby (daily crons only) vs Pro (minute crons, longer durations)?
4. AI jobs: `after()` only, Queues, or Workflow? Which jobs exceed 300 s today?
5. Keep app-level backups (→ Blob) or rely on the DB provider's backups/PITR?
6. Drop local AI (Ollama/LM Studio) entirely, or allow a user-supplied remote URL?
7. Which Postgres provider; per-preview DB branches or shared DB with migrations only on production?
8. Fate of desktop app, update-check/announcements/usage-ping, marketing `site/`.
9. Where do the one-off boot backfills go (migrations vs one-time script) — and can old ones be deleted?
10. Job progress UI: keep SSE (polling DB inside the stream) or switch to client polling?
11. Time zones: scheduled times now UTC — store the user's zone in Settings and compute in handlers?
12. Should Deployment Protection cover previews, and how does MCP/Google OAuth handle preview URLs?
