# Files that outlive a request go to private Blob storage

Backups, PDF zips, the stored Latest resume and large imports go to a private Vercel Blob store instead of a data directory, because serverless functions have no persistent disk. App-level nightly backups are kept, rather than relying only on the database provider's point-in-time restore, because they cover mistakes made inside the app and are portable between Postgres providers.
