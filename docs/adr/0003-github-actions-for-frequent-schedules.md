# Frequent schedules: Vercel's daily schedule plus an optional GitHub Actions workflow

Vercel Hobby runs schedules at most once a day, but the job agent, inbox and notification checks want to run every 15–30 minutes. Dossier Air always configures Vercel's daily schedule and ships an optional GitHub Actions workflow that calls the same secret-guarded schedule endpoints more often; Pro users raise Vercel's frequency instead. We chose this over requiring Pro or an external cron service so a deployment stays free, and because one set of endpoints serves every trigger.

## Consequences

- Runs can be late or skipped under GitHub load, so nothing may depend on exact times.
- GitHub disables scheduled workflows after 60 days without repo activity; the setup guide says so.
