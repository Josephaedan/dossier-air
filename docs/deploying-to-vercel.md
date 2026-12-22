# Deploying Dossier Air to Vercel

This guide takes you from nothing to a working Dossier Air on Vercel, with a Postgres database. You don't need to run the app on your computer. You need a GitHub account, a Vercel account and, for the password hash, a copy of this repository with Node.js 24 or later (only to run a one-line script).

## 1. Click Deploy

The **Deploy with Vercel** button in the [README](../README.md) opens Vercel's project form with this repository. Fill in the three variables the form asks for:

- `DOSSIER_PASSWORD`: the hash of your sign-in password (step 2).
- `DOSSIER_SECRET`: a random string of 32 characters or more (step 2).
- `CRON_SECRET`: a second random string of 32 characters or more (step 2).

Then add a database: add **Neon** from the Vercel Marketplace and connect it to this project. Its integration sets `DATABASE_URL` and `DATABASE_URL_UNPOOLED` for you. Also connect a **Blob** store from the project's **Storage** tab: it keeps the files that outlive a request, such as PDF downloads, backups and the Latest resume (see `BLOB_READ_WRITE_TOKEN` in step 4). Vercel then builds the project and deploys it to production.

Preview deployments (any branch or pull request) get no database. Their builds don't touch it, and they stay behind Vercel's deployment protection.

If you use Supabase or another Postgres instead, set `DATABASE_URL` yourself (step 3).

## 2. Make the password hash and the secret

Dossier Air never stores your password. It reads a hash of it from `DOSSIER_PASSWORD`.

**The password hash.** Choose the password you'll sign in with, then run this from a clone of the repository (`git clone https://github.com/Josephaedan/dossier-air`, then `npx corepack yarn install` once). It asks for the password twice, hidden, and prints the hash:

```bash
npx corepack yarn hash-password
```

Copy the printed `argon2id:…` line into `DOSSIER_PASSWORD`. It contains no `$`, so Vercel and `.env` files leave it alone.

If you can't clone the repository, this one-liner prints a hash too. Node.js 24 or later is enough. It puts the password on your command line, so it may stay in your shell history; prefer the script above when you can:

```bash
node -e "const c=require('crypto');const s=c.randomBytes(16).toString('base64url');c.argon2('argon2id',{message:process.argv[1],nonce:Buffer.from(s,'base64url'),memory:19456,passes:2,parallelism:1,tagLength:32},(e,h)=>{if(e)throw e;console.log('argon2id:m=19456,t=2,p=1:'+s+':'+h.toString('base64url'))})" 'your password'
```

**The secrets.** `DOSSIER_SECRET` signs sessions and encrypts stored API keys. `CRON_SECRET` lets Vercel's schedules call the app. Each needs at least 32 random characters. Make one with Node.js:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Run it twice, once for each secret. Changing `DOSSIER_SECRET` later signs you out. Changing `DOSSIER_PASSWORD` to a hash of a different password changes your sign-in password.

## 3. Choose the database

Any PostgreSQL works, as long as Dossier Air can reach it over the internet. Two free tiers are known to work:

- **Neon**, which the deploy button offers. Its free tier is enough for one person.
- **Supabase**, with its free project. Use its connection strings from the project's **Connect** panel.

Each provider gives you two connection strings, and Dossier Air uses both:

- **Pooled** (through a pooler such as PgBouncer, or the host name with `-pooler` on Neon). Many short connections share a few database connections. The app uses this one, in `DATABASE_URL`, because serverless functions open a new connection on every cold start.
- **Direct** (the database's own host, with no pooler). Migrations need it, because a pooler can't run every migration. Put it in `DIRECT_URL`. Neon's integration adds an unpooled string to the project's variables, named `DATABASE_URL_UNPOOLED` in Neon's docs; if you enter it yourself, use that name. Supabase's is the **Direct connection** string.

If you set only `DATABASE_URL`, migrations use it too. That works with a direct string, and fails with some poolers.

Set `DATABASE_URL` and `DIRECT_URL` for the **Production** environment. The build applies the migrations and seeds the built-in themes only in production builds.

## 4. Environment variables

Set these in the Vercel project under **Settings → Environment Variables**, for Production. After changing one, redeploy. Vercel doesn't apply it to a running deployment.

### Required

| Variable | What it is |
| --- | --- |
| `DOSSIER_PASSWORD` | The password hash from step 2. The app refuses to start without it, or with the password itself. |
| `DOSSIER_SECRET` | 32+ random characters, from step 2. The app refuses to start while it's missing or too short. |
| `DATABASE_URL` | The pooled connection string (step 3). Set by the Neon integration. |
| `DATABASE_URL_UNPOOLED` | Neon's direct connection string. Optional: set by the Neon integration; used for migrations when `DIRECT_URL` is unset. |

### Database and build

| Variable | What it is |
| --- | --- |
| `DIRECT_URL` | The direct connection string (step 3), used for migrations and the seed. Optional: without it, `DATABASE_URL_UNPOOLED` is used, and without that, `DATABASE_URL`. |

### Schedules

| Variable | What it is |
| --- | --- |
| `CRON_SECRET` | 32+ random characters, from step 2. Vercel sends it when it runs the daily schedules in `vercel.json`, and the optional GitHub Actions workflow sends it too. Unset, the schedule endpoints refuse every call and nothing periodic runs. |

Vercel's Hobby plan runs its schedules once a day. The frequent work (the job agent, inbox checks and notifications) needs the optional GitHub Actions workflow, described in step 6, or Vercel Pro.

### Automatic portfolio sync (optional)

| Variable | What it is |
| --- | --- |
| `CONTENT_SYNC_SECRET` | 32+ random characters (make one with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`). A GitHub Actions workflow in your content repository sends it as `Authorization: Bearer <secret>` to `POST /api/content-source/sync` on pushes to the default branch. Unset, the sync endpoint refuses every call. |

### Public address

| Variable | What it is |
| --- | --- |
| `DOSSIER_PUBLIC_URL` | The address the app is reached at, e.g. `https://dossier.example.com`. Google's sign-in redirects to it, and Chromium opens the print pages there to make PDFs, so set it to your production domain. Without it, the app uses the address of each request, which changes between deployments, and PDFs are printed from `VERCEL_URL`, which Deployment Protection blocks. |
| `VERCEL` | Set by Vercel; don't set it yourself. It tells the app to print PDFs with the serverless Chromium. |
| `VERCEL_URL` | Set by Vercel to the deployment's own address. PDFs are printed from it when `DOSSIER_PUBLIC_URL` is unset. |
| `VERCEL_ENV` | Set by Vercel: `production`, `preview` or `development`. It decides where the Latest resume's background render is handed to (the app's own render route): in production `DOSSIER_PUBLIC_URL`, else the production domain; on previews the preview's own address. |
| `VERCEL_PROJECT_PRODUCTION_URL` | Set by Vercel to the project's production domain. The render handoff calls it in production when `DOSSIER_PUBLIC_URL` is unset. |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | Set by Vercel once you turn on **Protection Bypass for Automation** (Project → Settings → Deployment Protection). On previews, the render handoff sends it to the preview's own address so Deployment Protection lets it through; without it previews fall back to `DOSSIER_PUBLIC_URL`. It covers the handoff only: printing doesn't send it, so a preview behind Deployment Protection still can't print its own pages. Not needed in production. |

### Time zone

Dossier Air has no time zone variable. Set yours in the app under **Settings → Data and backups → Your time zone**. Until you choose one, the browser's time zone is used. Vercel's functions run in UTC, so the setting matters for when the daily work runs: it prefers the night in your time zone, and it still runs once a day when only Vercel's 02:00 UTC call comes.

### AI provider (optional)

Dossier Air uses hosted AI only. Vercel AI Gateway is the default, and you can paste a key in **Settings → AI provider**. These variables set defaults; a choice saved in the app overrides them.

| Variable | What it is |
| --- | --- |
| `DOSSIER_AI_PROVIDER` | `ai-gateway` (default), `openai` (any OpenAI-compatible endpoint), `anthropic` or `mistral`. |
| `DOSSIER_AI_URL` | The endpoint for the `openai` provider, e.g. `https://ai-gateway.vercel.sh/v1`. |
| `DOSSIER_AI_MODEL` | The model, e.g. `anthropic/claude-sonnet-5-5`. |
| `DOSSIER_AI_KEY` | The provider's API key. Stored encrypted with `DOSSIER_SECRET` once a choice is saved in the app. |
| `DOSSIER_AI_TIMEOUT_SECONDS` | How long one AI call may take, in seconds. Default 120, at least 5. |

### Job search (optional)

| Variable | What it is |
| --- | --- |
| `DOSSIER_JOBS_SOURCE` | `jsearch`, `adzuna`, `freehire` or `off` (default: off until you choose). |
| `DOSSIER_JSEARCH_KEY` | JSearch key, from OpenWeb Ninja or RapidAPI. |
| `DOSSIER_JSEARCH_HOST` | `openwebninja` (default) or `rapidapi`, whichever your key is from. |
| `DOSSIER_ADZUNA_APP_ID` | Adzuna application ID. |
| `DOSSIER_ADZUNA_KEY` | Adzuna key. |
| `DOSSIER_FREEHIRE_URL` | Origin of a self-hosted FreeHire. Unset uses `https://freehire.me`. |

### Scoring (optional)

| Variable | What it is |
| --- | --- |
| `DOSSIER_SCORER` | `ai` (default), `jev`, `openai-decisions` or `openrouter`. `jev` needs the TypeSafe key. |
| `DOSSIER_TYPESAFE_KEY` | TypeSafe's key for Jev, from https://console.typesafe.ai/keys. |

### Google (optional)

Gmail and Google Calendar need an OAuth client of type **Web application** in Google Cloud Console, with the Gmail and Calendar APIs enabled. Its redirect URI is `<your address>/api/google/callback`. Publish the consent screen: unpublished, Google stops the access after 7 days. You can instead enter the client in **Settings → Google**, which stores it in the database.

| Variable | What it is |
| --- | --- |
| `DOSSIER_GOOGLE_CLIENT_ID` | The OAuth client ID. |
| `DOSSIER_GOOGLE_CLIENT_SECRET` | The OAuth client secret. Stored encrypted. |

### Blob storage and backups

| Variable | What it is |
| --- | --- |
| `BLOB_READ_WRITE_TOKEN` | The token for the private Vercel Blob store that keeps backups, PDF zips, large imports, PDFs waiting to be downloaded and the Latest resume. Vercel sets it when you connect a Blob store to the project (**Storage** tab). Without it, those features fail: there is no fallback to a local folder. |
| `DOSSIER_BACKUP_RETENTION_DAYS` | How many days of nightly backups to keep. Default 14, at least 1. |

### Test-only variables

These are for Dossier Air's own end-to-end tests. Never set them on a deployment. They point requests at fake services.

| Variable | What it is |
| --- | --- |
| `DOSSIER_JOBS_TEST_BASE_URL` | Points the job search at a fake service. |
| `DOSSIER_GOOGLE_TEST_BASE_URL` | Points Google sign-in and APIs at a fake service. |
| `DOSSIER_TYPESAFE_TEST_BASE_URL` | Points Jev's TypeSafe calls at a fake service. |
| `DOSSIER_GITHUB_TEST_BASE_URL` | Points GitHub Content source requests at a fake service. |
| `DOSSIER_API_URL` | Where the portal catalog is read from. The default is the upstream project's server, `https://api.dossier.aien.me/v1`; set it only for development against a local copy. |

## 5. Check the deployment

When the deployment is live, run the smoke test from a clone of the repository. It signs in, adds a skill to your profile, downloads the resume as a PDF and runs a schedule endpoint. It needs Chromium for Playwright, once:

```bash
npx corepack yarn playwright install chromium
SMOKE_PASSWORD='your sign-in password' CRON_SECRET='the CRON_SECRET value' npx corepack yarn smoke-test https://your-deployment.vercel.app
```

Use the production address, with no path after it. Use the password itself here, not its hash. The script never prints either secret. It adds one skill named "Dossier Air smoke test" to your profile. Delete it in the app afterwards.

A passing run ends with `Smoke test passed.`. A failing step names what went wrong, and exits with status 1.

## 6. Optional: the frequent schedules on GitHub Actions

`.github/workflows/schedule.yml` calls the schedule endpoints every 15 minutes, so the job agent, inbox checks and notifications run on Vercel's Hobby plan too. It does nothing until two secrets exist in your fork of the repository (**Settings → Secrets and variables → Actions**):

- `DOSSIER_URL`: your deployment's address, with no path, e.g. `https://dossier.example.com`.
- `CRON_SECRET`: the same value as in Vercel.

Then turn the workflow on under the **Actions** tab if GitHub has left it off. GitHub pauses scheduled workflows after 60 days without repository activity. Push a commit, or press **Run workflow**, to start it again.

## 7. What runs when you deploy

- **Production builds** run `yarn vercel-build` (`scripts/vercel-build.ts`): it generates the Prisma Client, applies the migrations with `prisma migrate deploy`, seeds the built-in themes, and builds Next.js. A failed migration fails the deployment, so the live app never runs with an old schema.
- **Preview builds** only generate the client and build Next.js. They never connect to the database.

## Troubleshooting

- **"Invalid environment"** in the function logs: a variable is missing or wrong. The message names it. It leaves out the values of passwords, keys and secrets.
- **The build fails with "The production build needs DATABASE_URL"**: add `DATABASE_URL` for the Production environment.
- **Migrations fail on a pooled URL**: set `DIRECT_URL` to the direct string.
- **The smoke test can't sign in**: `SMOKE_PASSWORD` must be the password whose hash is `DOSSIER_PASSWORD`.
- **Google sign-in redirects to the wrong address**: set `DOSSIER_PUBLIC_URL` to your production domain and add `<domain>/api/google/callback` to the Google client.
