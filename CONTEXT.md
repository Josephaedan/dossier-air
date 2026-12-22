# Dossier Air

A fork of Dossier that needs no server of your own: it deploys to Vercel (or any Next.js host) with any Postgres. One Owner keeps their job search in it, and can let Visitors get their resume from their own site.

## Language

**Owner**:
The one person a Dossier Air deployment belongs to, signed in with its password.
_Avoid_: user, admin

**Visitor**:
Anyone using the Public resume. Never signs in.
_Avoid_: user, recruiter (a visitor may be one, but nothing depends on it)

**Portfolio**:
The Owner's own public website, separate from Dossier Air, which may show their experiences and embed the resume.

**Content source**:
Where the Public profile's content comes from, one per deployment: Dossier Air itself (the default, filled by importing a resume and editing), or a connected Git repository of Portfolio content.
_Avoid_: CMS, data source

**Portfolio content**:
Files in a Git repository, in Dossier Air's documented content format, describing experiences, projects, education, achievements and technologies. Only exists when the Owner connects a repository as the Content source.
_Avoid_: portfolio data

**Resume import**:
Filling a profile from an existing resume (a PDF, Word or Markdown file, or a Google Doc), by merging into it or replacing it, after the Owner sees what changes.

**Content API**:
The read-only, public JSON Resume view of the Public profile that Portfolios can build from; a webhook tells them when it changes.

**Public profile**:
The one profile that Visitors' resumes and the Content API are made from. When the Content source is a Git repository, it mirrors the Portfolio content and changes made in Dossier Air are proposed back as a pull request.
_Avoid_: main profile, default profile

**Public field**:
A contact detail of the Public profile that the Owner allows on resumes given to Visitors.

**Base resume**:
The Owner's curated resume made from a profile: the items they chose, in their order, in the profile's theme. The profile keeps everything, and Tailored resumes draw on all of it.
_Avoid_: default resume, master resume

**Visitor budget**:
The monthly amount in US dollars ($5 unless the Owner changes it) that Visitors' AI use, such as a Tailored resume, may cost, counted apart from the Owner's own AI use. The Latest resume is rendered ahead of time and costs nothing against it.

**Allowed sites**:
The Owner's list of sites (origins) whose pages may call the Public resume's addresses from a browser. A plain link needs none.

**Proposed change**:
In Git mode only: an edit the Owner makes to the Public profile in Dossier Air that isn't in the Portfolio content yet. It counts at once (Visitors' resumes use it) and stays proposed until merged; if it's turned down, the Portfolio content wins again.
_Avoid_: draft, pending edit

**Headline** and **Summary**:
Dossier Air's own words about the Owner at the top of a resume; not Portfolio content. A Tailored resume rewrites the Summary for its posting; the Headline is never rewritten.
_Avoid_: about, bio (the Portfolio's About section is separate, hand-written text)

**Latest resume**:
The Public profile's Base resume as Visitors get it: the same items, order and theme, with only the Public fields and never References. It isn't tailored to any posting. It is rendered ahead of time and kept in Blob storage; it's rendered again when the Public profile (or an edit to it), its Base resume or the Public fields change, and removed when the Public resume is turned off.
_Avoid_: base resume (that's the Owner's own, with every contact detail)

**Public resume**:
The Owner's opt-in feature that lets Visitors get a Latest or Tailored resume, embedded in the Portfolio or any site.

**Tailored resume**:
A resume made from the Public profile for one posting a Visitor gives, using only facts from the profile.

**Match notes**:
What a Visitor sees beside a Tailored resume: which of the posting's requirements the Owner meets, and which are gaps. A Tailored resume comes with Match notes and never with a cover letter.

**Lead**:
The record of one Visitor's tailoring request (the posting and when), which the Owner can turn into an Application.
_Avoid_: request, inquiry

**Application**:
One job the Owner applies to, tracked from draft to offer. Only the Owner makes them.

## Relationships

- A **Visitor** gets a **Latest resume** or a **Tailored resume**, both made from the **Public profile**.
- Each **Tailored resume** a Visitor asks for leaves one **Lead**.
- A **Lead** becomes at most one **Application**.
- Each deployment has one **Content source**. When it's a Git repository, the **Public profile** mirrors the **Portfolio content**; other profiles are Dossier Air's alone either way.
- The **Content API** always reads the **Public profile**, whatever the Content source.
- **Proposed changes** to the Public profile travel together, as one proposal to the Portfolio, until it's merged or turned down.
- The Public profile's Headline, Summary and other Dossier-only sections never become Portfolio content.

## Flagged ambiguities

- "Source of truth" for the Public profile: resolved per deployment as the **Content source**. Dossier Air by default; the Portfolio content when a Git repository is connected, where Dossier Air's edits are proposals until merged.
