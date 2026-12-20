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

**Portfolio content**:
Files in a GitHub repository, in Dossier Air's documented content format, describing experiences, projects, education, achievements and technologies. When the Owner connects one, it is the source of truth for everything it describes; without one, Dossier Air's own data is.
_Avoid_: portfolio data, CMS

**Public profile**:
The one Dossier profile that Visitors' resumes are made from. It mirrors the Portfolio content; a change to it in Dossier is proposed back to the Portfolio as a pull request.
_Avoid_: main profile, default profile

**Public field**:
A contact detail of the Public profile that the Owner allows on resumes given to Visitors.

**Proposed change**:
An edit the Owner makes to the Public profile in Dossier that isn't in the Portfolio content yet. It counts at once (Visitors' resumes use it) and stays proposed until merged; if it's turned down, the Portfolio content wins again.
_Avoid_: draft, pending edit

**Headline** and **Summary**:
Dossier Air's own words about the Owner at the top of a resume; not Portfolio content. A Tailored resume rewrites the Summary for its posting; the Headline is never rewritten.
_Avoid_: about, bio (the Portfolio's About section is separate, hand-written text)

**Latest resume**:
The resume made from the Public profile as it stands, not tailored to any posting.
_Avoid_: base resume (that's the Owner's own view of a profile as a resume)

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
- The **Public profile** mirrors the **Portfolio content**. Other profiles are Dossier's alone.
- **Proposed changes** to the Public profile travel together, as one proposal to the Portfolio, until it's merged or turned down.
- The Public profile's Headline, Summary and other Dossier-only sections never become Portfolio content.

## Flagged ambiguities

- "Source of truth" for the Public profile: resolved as the **Portfolio content**. Dossier's copy is a mirror, and its edits are proposals until merged.
