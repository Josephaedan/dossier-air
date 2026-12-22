# The Public resume is a browser-called API with an embed, tailored in one streamed request

Visitors' browsers call Dossier Air's public endpoints directly, allowed by a CORS list of the Owner's sites, through an embed script any site can include. A Tailored resume is made in one request that streams its progress and ends with Match notes and a PDF, reusing the existing tailoring pipeline and fact guard. Postings come as pasted text or uploaded files only; URLs are never fetched.

## Considered Options

- A proxy route on the Owner's site: ties the feature to sites with a server, and most portfolios are static.
- A background job the page polls: needs the job machinery for strangers' requests; one request fits within the function limit, and a closed tab just loses that one run.
- Fetching posting URLs: turns the deployment into a proxy to arbitrary sites, a server-side request forgery and abuse risk.

## Consequences

- Visitor requests cost the Owner money, so they're guarded by bot checks, per-address rate limits, a posting size limit and a monthly Visitor budget counted apart from the Owner's own AI use. When the budget is spent, Tailor answers "paused" and the embed offers the Latest resume.
- Tailored resumes never include a cover letter.

## Amendment (22 December 2026)

The bot check is dropped. It used Vercel BotID, but BotID needs a browser half: a client script that loads its challenge from the page it runs on. The embed is a plain script on other people's sites, where that half can't run. Without it, Vercel's docs say BotID reports every request as a bot, real people's too, so on Vercel tailoring would refuse every Visitor (#69). Tailoring is now guarded by Allowed sites for browsers, 3 requests an hour and 10 a day per address, the posting size limit and the monthly Visitor budget.
