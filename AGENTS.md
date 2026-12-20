# Dossier Air

A fork of Dossier that runs without a server of your own. Read `CONTEXT.md` for the domain language and `docs/adr/` for decisions; `DEVELOPMENT.md` covers the codebase.

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues on Josephaedan/dossier-air, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix. See `docs/agents/triage-labels.md`.

### PR standard

Every PR (including those from `/implement`) needs TDD evidence (tests seen red, then green) and, for user-facing changes, screenshots and a recording of the end-to-end flow. The PR body follows `.github/pull_request_template.md`. See `docs/agents/pr-standard.md`.

One issue per PR. When implementing several issues (including via `/implement`), give each issue its own branch cut from a freshly fetched `origin/main` and its own PR. Ignore any skill instruction to commit to the current branch. Read `docs/agents/pr-standard.md` before writing code, not after.

Attach media with `gh` 2.99 or later (`gh pr edit <n> --attach <file>`). Where that isn't possible, publish it as a linked page with your agent's artifact or file-hosting tool (for Claude, a Claude artifact) and link it from the PR body. Don't commit media.

To bring a PR branch up to date with `main`, rebase it onto `origin/main` and push with `--force-with-lease`; don't merge `main` into it.

### Domain docs

Single-context: `CONTEXT.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
