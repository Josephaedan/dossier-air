# PDFs render with a serverless Chromium against the existing print pages

Upstream renders PDFs with a pooled Chromium installed in its Docker image. Dossier Air uses a serverless Chromium build inside the functions that render, loading the deployment's own print pages through its public URL with the existing print tokens. This keeps all sixteen themes and the theme builder unchanged.

## Considered Options

- An external render service: another account and secret for every Owner, and resume data sent to a third party.
- Rewriting the resumes for a non-browser renderer: would mean redoing every theme and the theme builder.

## Consequences

- Cold starts make a first render slow, so the Latest resume is rendered ahead of time and stored, not rendered per Visitor.
- Only PDF functions include Chromium, to keep other functions small.
- The Latest resume is re-rendered in the background after any profile edit, and edits come from functions with no Chromium. So on Vercel the render job is not run in the function that queued it: it is handed, over the deployment's public address with a short-lived token made from `DOSSIER_SECRET`, to `/api/internal/render-latest-resume`, which ships Chromium and runs the job after answering (#62). That route, not the public Latest resume addresses, is what carries Chromium, and a handoff that fails fails the job, so a stuck one can't block later renders. Elsewhere the job still runs in-process.
