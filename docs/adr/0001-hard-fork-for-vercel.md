# Dossier Air: a hard fork of Dossier that needs no server of your own

Dossier Air is a renamed hard fork of AienTech/dossier for people who want Dossier without running a machine: one-click deploy to Vercel (or any Next.js host), bring any Postgres (Neon and Supabase free tiers work). It drops upstream's self-host machinery: the desktop app, the marketing site, Docker/CapRover, SQLite, local AI models, update checks, announcements and the usage ping. We chose a hard fork over tracking upstream because nearly every change (Postgres-only, stateless jobs, scheduled endpoints, serverless PDFs) conflicts with upstream's single-long-lived-process design, and a new name keeps it from being confused with the self-host project.

## Consequences

- Upstream fixes are cherry-picked by hand, if at all.
- AGPL-3.0: the repo stays public, keeps upstream's licence and notices, and credits AienTech/dossier.
- Anything personal to one deployment (domains, repositories, budgets, time zone) is configuration, never code.
