# Portfolio content format

When you connect a Git repository as the **Content source** (ADR-0002), Dossier Air reads files from your configured content path (for example `content/`) using one documented format.

Entries are matched by their **repository file path**, so running **Sync from portfolio** again updates existing entries instead of creating duplicates — even if you rename a role, company, project, or degree. Deleting a file removes the matching synced entry on the next sync.

**Headline**, **Summary**, contact basics, languages, certifications, publications, references, facts, and any other custom sections stay in Dossier Air and are never overwritten by a sync.

## Directory layout

```text
<content-path>/
  experience/
    acme-staff-engineer.md
  projects/
    dossier-air.md
  education/
    state-university.md
  achievements/
    open-source-award.md
  technologies/
    typescript.json
```

Files outside these five folders (or with other extensions) are ignored.

## Markdown entries (`experience`, `projects`, `education`, `achievements`)

Each markdown file starts with YAML frontmatter delimited by `---`, followed by bullet points (`- ...`) or notes in the body. Unknown frontmatter keys are preserved when writing back.

### Free-text dates

Date fields accept common free-text formats and store the original string so writing back keeps your format intact:

- Ongoing: `Present`, `Current`, `Ongoing`, `Now`, `Today`
- Year only: `2022`
- ISO / numeric: `2022-01`, `2022/9`, `2022-04-15`, `03/2021`, `12-2020`
- Month and year: `Jan 2022`, `January 2022`, `Sept. 2021`, `2023 Nov`
- Season and year: `Spring 2021`, `Summer 2021`, `Fall 2021`, `Autumn 2021`, `Winter 2021`

### `experience/*.md`

```markdown
---
role: Senior Engineer
company: Acme Corp
location: Berlin
descriptor: Developer tooling
volunteering: false
startDate: Jan 2022
endDate: Present
technologies: [typescript, postgres]
order: 0
---

- Built the sync engine
- Reduced CI time by 50%
```

Aliases accepted: `title` for `role`, `start` for `startDate`, `end` for `endDate`, `sort` for `order`.

### `projects/*.md`

```markdown
---
name: Dossier Air
link: https://github.com/example/dossier-air
startDate: Summer 2021
endDate: 2022-03
technologies: [typescript]
---

- Serverless resume builder
```

Aliases accepted: `title` for `name`, `url` for `link`, `start` for `startDate`, `end` for `endDate`, `sort` for `order`.

### `education/*.md`

```markdown
---
degree: BSc Computer Science
school: State University
startDate: 2016
endDate: 2020
---

Honors graduate
```

Aliases accepted: `title` for `degree`, `institution` for `school`, `start` for `startDate`, `end` for `endDate`, `sort` for `order`.

### `achievements/*.md`

Imported into a custom section titled **Achievements** on the Public profile.

```markdown
---
title: Open Source Award
subtitle: Maintainers Summit
date: Oct 2023
link: https://example.com/award
---

- Recognized for developer tooling
```

You can also use `startDate` and `endDate` instead of `date`. Aliases accepted: `name` for `title`, `issuer`/`organization` for `subtitle`, `url` for `link`, `sort` for `order`.

## Technologies (`technologies/*.json`)

Each JSON file becomes a skill on the Public profile and is linked to every experience and project that lists its slug (the filename without `.json`, or an explicit `slug` field) or its `name`. `subtitle`, `link`, and any extra JSON fields are kept for round-trip write-back.

```json
{
  "name": "TypeScript",
  "subtitle": "Typed JavaScript at scale",
  "link": "https://www.typescriptlang.org",
  "group": "Languages"
}
```

Aliases accepted: `url` for `link`, `sort` for `order`.

## GitHub token scope

When connecting a GitHub repository, create a **fine-grained personal access token** scoped to that single repository with **Contents: Read and write** (read-only works for import; write is needed for pull requests in future issues). Dossier Air encrypts the token with a key derived from `DOSSIER_SECRET` and never sends it back to the browser.

## Automatic sync

To re-sync the Public profile automatically whenever the content repository's default branch changes:

1. Set `CONTENT_SYNC_SECRET` (at least 32 random characters, e.g. `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`) in Dossier Air's environment variables and redeploy.
2. Copy [`docs/examples/sync-portfolio.yml`](examples/sync-portfolio.yml) to `.github/workflows/sync-portfolio.yml` in your content repository (adjust the branch name and optional `paths` filter to match your setup).
3. In your content repository's **Settings → Secrets and variables → Actions**, add:
   - `DOSSIER_URL`: your Dossier Air deployment address, e.g. `https://dossier.example.com`
   - `CONTENT_SYNC_SECRET`: the same secret value set in Dossier Air

On every push to the default branch, the workflow sends `POST /api/content-source/sync` with `Authorization: Bearer <CONTENT_SYNC_SECRET>`. The endpoint:

- Refuses calls without the matching bearer secret (`401`).
- Runs the same sync as **Sync from portfolio**.
- Removes entries whose files were deleted from the repository (and deletes the synced **Achievements** section if all achievement files are gone).
- Skips files that fail to parse (invalid frontmatter, missing closing `---`, invalid JSON, or missing required fields) and reports each by path and reason in `warnings` and `skippedFiles`, while valid files still sync.
- Re-renders the **Latest resume** after a sync that changed the Public profile while the Public resume is enabled (no-op re-syncs skip rendering).
- Fails loudly if the workflow receives a non-2xx response (for example `409` if Git mode isn't configured, or `502` if GitHub refuses access).
