# The Public resume is a browser-called API with an embed, tailored in one streamed request

Visitors' browsers call Dossier Air's public endpoints directly, allowed by a CORS list of the Owner's sites, through an embed script any site can include. A Tailored resume is made in one request that streams its progress and ends with Match notes and a PDF, reusing the existing tailoring pipeline and fact guard. Postings come as pasted text or uploaded files only; URLs are never fetched.

## Considered Options

- A proxy route on the Owner's site: ties the feature to sites with a server, and most portfolios are static.
- A background job the page polls: needs the job machinery for strangers' requests; one request fits within the function limit, and a closed tab just loses that one run.
- Fetching posting URLs: turns the deployment into a proxy to arbitrary sites, a server-side request forgery and abuse risk.

## Consequences

- Visitor requests cost the Owner money, so they're guarded by bot checks, per-address rate limits, a posting size limit and a monthly Visitor budget counted apart from the Owner's own AI use. When the budget is spent, Tailor answers "paused" and the embed offers the Latest resume.
- Tailored resumes never include a cover letter.
