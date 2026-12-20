# Each deployment has one Content source: Dossier Air by default, or a connected Git repository

Most Owners keep their career history in a resume file, not a repository, so by default Dossier Air's own database is the Content source: Owners fill the Public profile by importing a resume (PDF, Word, Markdown or a Google Doc) and editing it in place. Owners whose Portfolio is built from files in a Git repository can instead connect that repository as the Content source, through an optional Git content adapter: its files, in Dossier Air's documented format, become the source of truth; an edit in Dossier Air takes effect at once as a Proposed change and is sent back as commits on one rolling pull request; a change on the default branch re-syncs, so a closed, unmerged pull request reverts. Either way, Portfolios can read the Public profile through a read-only content API in JSON Resume format, and be told about changes by a webhook.

We chose a per-deployment Content source over a single model because each fits a real group of Owners: a resume-first default needs no tokens or repositories, while the Git adapter keeps content versioned, reviewable and buildable when Dossier Air is down. JSON Resume was chosen for the content API because it's an existing standard with themes and tools, rather than a format of our own.

## Considered Options

- Git repository as the only source (this ADR's first version): too restrictive, since most Owners don't keep their content in a repository.
- Headless CMS adapters (Sanity, Contentful, Notion): each needs its own mapping and API; left until someone asks.

## Consequences

- The Git adapter sits behind a small interface (read content, write content, open or update a pull request) so other Git hosts can be added later; GitHub is the first.
- In Git mode, only the fields the content format has round-trip; Headline, Summary, languages, certifications, publications and references stay in Dossier Air. Free-text dates are parsed into dates and written back in the same format.
- In Git mode, Dossier Air holds a token scoped to that one repository.
