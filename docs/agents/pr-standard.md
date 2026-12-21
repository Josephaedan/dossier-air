# PR standard

Every pull request, including those opened by `/implement`, meets this standard. `/code-review` checks it on the Standards axis. The PR body follows `.github/pull_request_template.md`.

## 1. TDD evidence (required)

Build test-first: red, then green, then refactor, one behaviour at a time.

- Every new or changed behaviour has a test that was **seen failing** before the implementation existed.
- The PR body lists each such test (file and test name) and the behaviour it pins down.
- Unit and integration tests run with `npm test` (Vitest). End-to-end tests run with `npm run test:e2e` (Playwright).
- Both suites pass on the final commit. Paste the summary lines into the PR body.
- Bug fixes start with a regression test that reproduces the bug.

No production code without a failing test first. If something truly can't be tested (pure config, copy changes), say so and say why.

## 2. Visual evidence (required for user-facing changes)

- **Screenshots** of each main feature change, showing the end state (and the before state where it helps).
- **A recording of the end-to-end flow** the change affects: a Playwright video (`video: 'on'` for the run, or `--video=on`) or a GIF, from the entry point to the outcome.
- Put them in the PR body. Don't commit media to the repo. In order of preference:
  1. **`gh` 2.99 or later:** `gh pr edit <n> --attach './shot.png#Alt text' --attach './flow.webm'` uploads each file to GitHub and appends it to the body (up to 50 files; a video takes no `#alt`). Then move each one under its heading in the Visual evidence section. Check `gh --version` first.
  2. **If that isn't possible** (an older `gh` you can't upgrade, or an environment that blocks GitHub's GraphQL API or binary uploads), publish the screenshots and recordings as one page with whatever artifact or file-hosting tool your agent has (a page that holds images and plays video, reachable by a link), and link it from the Visual evidence section, one anchor per PR where the page covers several. For Claude, a Claude artifact works: publish the page with its files and link the artifact's URL. Make sure reviewers can open the link (share it if the tool starts it private), and say in the PR body that the media is behind a link.
  3. A person can always drag the files into the GitHub editor.
- Where it is cheap, capture them from the Playwright E2E test itself, so the recording shows the tested flow.

### Making the recording for a PR

CI's videos play too fast to follow: Playwright clicks each step as quickly as the page allows, so progress messages and toasts flash past. For a recording a reviewer can watch, make it locally from the spec that shows the change:

```sh
yarn build
yarn test:e2e:record e2e/agent.spec.ts
```

`yarn test:e2e:record` runs the spec you name (any Playwright arguments work, such as `-g "finds, scores"` to pick one test) with `E2E_RECORD=1`. That one variable, read by `e2eRecordingSettings` in `scripts/e2e-recording.ts`, does three things:

- a half-second pause before each browser action (`launchOptions.slowMo`);
- a video of every test;
- a 300 ms hold after each page change or action, and after each `expect` resolves, so toasts and progress messages that appear during a step stay in view. Every spec gets this, because every spec imports `test` and `expect` from `e2e/record.ts` (not `@playwright/test`), and that file does the holding (`holding` in `scripts/e2e-holding.ts`). Outside recording mode the hold is 0 and the wrapper returns the page unchanged.

Without the variable, `yarn test:e2e` and CI run at full speed, as before. The paced run uses Playwright's usual per-test timeout (60 seconds); a spec that runs past it fails, and then the recording isn't usable.

The videos are written to `test-results/<test name>/video.webm`. Watch one before you attach it: each step should stay on screen long enough to read, and the state changes the PR is about should be visible. Then attach it to the PR (see above), and say in the Visual evidence section which spec and test it shows.

If the local run can't finish (on a machine without the local database, for example), run the **E2E recording** workflow instead, on your branch: `gh workflow run e2e-record.yml -R Josephaedan/dossier-air --ref <branch> -f spec=e2e/agent.spec.ts`. Download the `e2e-recording` artifact with `gh run download <run-id> -R Josephaedan/dossier-air -n e2e-recording`; its videos are under `test-results/`.

Paced runs are for watching only: don't use their timings as a pass or fail signal, and don't commit the videos.

Changes with no UI (refactors, tooling, docs) write **"No user-facing change"** under the visual evidence heading, instead of leaving it out.

## 3. CI enforcement

`.github/workflows/pr.yml` runs on every pull request into `main`:

- **TDD guard:** fails when production code under `src/` changes but no test file does (`*.test.ts(x)`, `e2e/`, `src/test/`). If the change truly can't be tested, add the `no-test-needed` label and say why in the PR body.
- **Checks** (`ci.yml`): lint, type-check, unit and database tests with the coverage thresholds, and the Playwright E2E suite. Every spec is recorded on video, and the `playwright-report` artifact is kept for 7 days. Take the E2E recording for the PR body from there.

Don't merge while either check is red.

## 4. Scope

- Link the issue the PR closes (`Closes #N`).
- One issue per PR. Note any follow-ups as new issues, not as extra changes in this PR.
