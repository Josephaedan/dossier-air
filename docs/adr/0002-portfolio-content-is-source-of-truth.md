# Connected Portfolio content is the source of truth for the Public profile

An Owner may connect a GitHub repository whose content follows Dossier Air's documented format (experience, projects, education, achievements, technologies as markdown/JSON with frontmatter). When connected, that content is the source of truth and the Public profile mirrors it: an edit in Dossier Air takes effect at once as a Proposed change and is sent back as commits on one rolling pull request; a change on the repository's default branch re-syncs, so a closed, unmerged pull request reverts. We chose one documented format over per-user field mappings to keep the adapter small and let any static site generator use it, and the repo over Dossier Air's database as the source so the content stays versioned, reviewable and buildable when Dossier Air is down. With no repository connected, Dossier Air's own data is the source, as upstream.

## Consequences

- Only the fields the format has round-trip; Headline, Summary, languages, certifications, publications and references stay in Dossier Air.
- Free-text dates in the content are parsed into Dossier Air's dates and written back in the same format.
- Dossier Air holds a GitHub token scoped to that one repository.
