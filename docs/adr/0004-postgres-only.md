# Postgres only; SQLite support removed

Dossier Air supports only PostgreSQL. Upstream also runs on a single SQLite file for one-container installs, but a serverless deployment has no persistent local disk for that file, and keeping a second schema, a second set of migrations, a native SQLite dependency and the "works in both" coding rules costs effort on every schema change for no benefit here. Any Postgres works; Neon and Supabase free tiers are the documented defaults.
