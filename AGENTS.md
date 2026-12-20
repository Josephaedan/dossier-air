# Dossier Air

A fork of Dossier that runs without a server of your own. Read `CONTEXT.md` for the domain language and `docs/adr/` for decisions; `DEVELOPMENT.md` covers the codebase.

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues on Josephaedan/dossier-air, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix. See `docs/agents/triage-labels.md`.

### PR standard

Every PR (including those from `/implement`) needs TDD evidence (tests seen red, then green) and, for user-facing changes, screenshots and a recording of the end-to-end flow. The PR body follows `.github/pull_request_template.md`. See `docs/agents/pr-standard.md`.

### Domain docs

Single-context: `CONTEXT.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
