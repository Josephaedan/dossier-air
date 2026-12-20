# How the resume import shows what would change

When someone imports a resume into a profile that already has entries, the preview shows a card, **What would change in your profile**, before they choose Merge or Replace. This page explains how that card is worked out, what it shows in each case, and where it falls short.

The code involved:

| Piece | File | Runs on |
| --- | --- | --- |
| Matching entries and finding changed fields | `src/lib/profile-import-changes.ts` (`importChanges`) | Server, through the `profileImportChanges` action |
| Word and line differences inside a field | `src/lib/text-diff.ts` (`diffWords`, `diffLines`) | Browser |
| The card | `Changes` and its helpers in `src/app/(app)/profile/import/profile-import.tsx` | Browser |
| What Merge and Replace actually do | `src/lib/profile-import-apply.ts` | Server |

The card is a preview of `profile-import-apply.ts`. The comparison copies its rules for matching entries instead of calling the same code, so **if the merge's matching changes, `profile-import-changes.ts` has to change with it.**

## The two levels of comparison

The comparison happens in two steps:

1. **Entries** (server). Each entry in the resume is matched to an entry in the profile, using the same rules the merge uses. This decides whether an entry is new, changed, or missing from the resume.
2. **Text** (browser). For a changed entry, each field that differs is compared word by word, or line by line for bullets. This decides which words get highlighted.

### Step 1: matching entries

Sections compared: experience, projects, education, certifications, publications and references. Basics and languages aren't compared entry by entry. For Replace, the card also lists what a replace clears besides entries (see "What only a replace clears" below).

An entry is matched by its key, never by its position:

| Section | Key (two entries are the same if…) |
| --- | --- |
| Experience | role **and** company match |
| Projects | name matches |
| Education | degree **and** school match |
| Certifications | name matches |
| Publications | citation text matches |
| References | name matches |

"Match" uses `sameName`: leading and trailing spaces are ignored, and so is case (`"acme"` matches `"Acme"`). Accents still count (`"Café"` doesn't match `"Cafe"`). The merge uses the same rule.

Each resume entry then ends up in one of three groups:

- **New** (`added`): no profile entry matches it. A merge adds it.
- **Changed** (`changed`): a profile entry matches it, and at least one field reads differently (see below). A merge updates that entry.
- **Missing** (`missing`): a profile entry that no resume entry matched. A merge keeps it; a replace removes it.
- **Cleared** (`cleared`): a matched entry with fields the profile fills and the resume leaves blank. A merge keeps those fields; a replace deletes the entry and makes it again from the resume, so they go.
- **Related** (`related`): a new entry next to a missing one that looks like the same thing renamed: the same company (experience) or school (education). A merge keeps both, so the card says so.

A matched entry with no differing fields is left out of the card, because nothing would happen to it.

If the profile has no entries at all, `importChanges` returns `null` and the card doesn't appear. The plain preview is enough, because everything would be new.

### Which fields count as changed

For each matched pair, every field the merge fills is turned into text and compared:

| Section | Fields compared |
| --- | --- |
| Experience | Location, Description, Dates, Volunteering, Bullets |
| Projects | Link, Dates, Bullets |
| Education | Dates, Notes |
| Certifications | Issuer, Credential ID, Link, Obtained, Expires |
| Publications | Link |
| References | Relation, Company, Email, Phone |

Dates are compared as displayed text (`formatDateRange` / `formatMonthYear`), so "Mar 2021 – Present" and "Mar 2021 – Aug 2024" differ. Volunteering is compared as "Yes"/"No".

A field counts as changed only when **the resume has a value for it** and that value differs from the profile's after trimming spaces at the start and end. **A field the resume leaves blank is never a change**, because the merge keeps the profile's value in that case (`filled()` in the merge skips empty fields). This is why "Empty" can appear on the profile side but never on the resume side.

The comparison is exact apart from those trimmed spaces: a difference in case or punctuation is a change. "led the team" vs "Led the team" is a change, and so is "30%." vs "30%". This is on purpose: the merge would write the resume's exact text, so the card says so.

### Step 2: highlighting what differs in a field

For each changed field the browser works out the highlights with `text-diff.ts`. Both functions use a **longest common subsequence** (LCS): they find the longest run of items that appear in both texts in the same order. Those items stay plain, and everything else is highlighted.

**`diffWords(before, after)`**, for every field except Bullets:

1. Split both texts into words and the spaces between them (`split(/(\s+)/)`), keeping the spaces.
2. Find the words both texts share, in order (LCS). If they share fewer than half the words of the longer text, mark each text whole and stop: a rewrite that happens to keep "for" and "people" reads better as a rewrite than as scattered highlights.
3. Mark every other word as changed. A space sitting between two changed words is marked changed too, so "Aug 2024" is highlighted as one piece instead of "Aug" and "2024" separately.
4. Join neighbouring words of the same kind into parts.

The profile side shows its changed parts in `<del>` (red highlight); the resume side shows its changed parts in `<ins>` (green highlight).

Example: `"Mar 2021 – Present"` → `"Mar 2021 – Aug 2024"` keeps `Mar 2021 – ` plain and highlights `Present` on the left and `Aug 2024` on the right.

Words are compared exactly, so `led` vs `Led`, or `30%.` vs `30%`, highlight the whole word.

**`diffLines(before, after)`**, for Bullets (one bullet per line):

1. Split both texts into lines, trim each, and drop blank lines. So extra blank lines or indentation never show as a change.
2. Find the lines both share, in order (LCS). Those bullets stay plain (shown in grey).
3. Between two shared lines there's a "gap" on each side: lines dropped from the profile and lines added by the resume. Within a gap, the first dropped line is paired with the first added line, the second with the second, and so on. A paired line is compared with `diffWords`, so only the edited words are highlighted. That's how "Cut latency by **30%**" → "Cut latency by **42%**" highlights only the number.
4. A dropped or added line with no partner in its gap is highlighted whole.

## What the card shows

The card comes first in the preview, above everything read from the resume: on a re-import, it's what the choice turns on.

| Kind | Sign | Look | Screen readers hear |
| --- | --- | --- | --- |
| New | **+** | green row | "New: …" |
| Changed | **~** | amber row, with the fields table under it | "Changed: …" |
| Kept (Merge) | **·** | grey, dashed border, folded into one row per section | "Kept: …" |
| Removed (Replace) | **−** | red row, title struck through | "Removed: …" |

Kept takes a neutral dot rather than "=", which reads as "the same in both" to anyone who knows diffs. A kept entry isn't in the resume at all.

At the top, one count per kind ("1 new", "2 changed", "3 kept, not in the resume" or "3 removed"). A kind with a count of 0 is hidden.

The **Preview** switch (Merge / Replace) changes only the preview. It starts on Merge, and the buttons at the end follow it: the previewed choice is the primary button. On Merge, the kept entries of a section fold into one row ("3 not in the resume · stay as they are") that opens to list them. On Replace:

- missing entries are listed one by one as removed;
- a changed entry also shows the fields a replace would empty (resume side "Empty"), and an entry whose only difference is such fields shows as changed;
- a last group, **Also cleared by a replace**, lists the headline and summary when the resume gives none, the skills the resume doesn't list, and any section ordered by hand (a replace orders it by date again).

When a replace would do exactly what a merge does, the switch is hidden and the card says so.

A new entry with a related missing one (same company or school) says so under its title: "Same company as “…”, which isn't in the resume. A merge keeps both, as separate entries".

A changed entry shows a table: field name, **In your profile** (red background) and **From the resume** (green background). On narrow screens the columns stack, the column headings are hidden, and each cell starts with its own label ("In your profile", "From the resume") so the sides never rest on colour alone.

## Use cases

The cases below show what the card shows for each kind of difference, and what Merge then does.

| Situation | What the card shows | What Merge does |
| --- | --- | --- |
| Resume has a role the profile doesn't | **+** New | Adds it |
| Profile has a role the resume doesn't | **·** Kept (Merge) / **−** Removed (Replace) | Keeps it (Replace removes it) |
| Same role, resume has new dates | **~** Changed, Dates row, only the differing part highlighted | Updates the dates |
| Same role, resume leaves location blank | No change on Merge; on Replace, Location shows as emptied | Keeps the profile's location (Replace empties it) |
| Same role, nothing differs | Not shown | Nothing changes |
| Role is renamed (e.g. "Designer" → "Senior Designer" at the same company) | **+** New "Senior Designer", with a note that it shares a company with "Designer", and **·**/**−** for "Designer" | Adds a second role; the old one stays (Replace removes it) |
| Only case differs in the key ("acme payments" vs "Acme Payments") | Treated as the same entry | Updates it |
| Only case or punctuation differs in a field | **~** Changed, the word highlighted | Writes the resume's text |
| One bullet edited | **~** Changed, Bullets row, only the edited words highlighted | Replaces the bullets with the resume's |
| A bullet added at the end | **~** Changed, the new bullet highlighted on the right | Replaces the bullets with the resume's |
| Bullets reordered, same text | **~** Changed (see below) | Replaces the bullets, so their order changes |
| Entries reordered, same content | Nothing | Nothing; the profile's order stays |
| Profile has no entries yet | No card | Adds everything |

A renamed role isn't seen as the same entry, because the key changed. Merging leaves both versions in the profile. The card points it out under the new role when the company (or school) is the same; it can't tell a renamed role from a promotion, where both roles belong on the resume as stacked entries (the usual case), so it only says what a merge does.

## When the content is the same but the order isn't

### Entries in a different order: no change

Entries are matched by key, never by position, so a resume that lists the same roles in a different order shows **nothing** for them. That's correct: the merge updates matched entries in place and never changes their `sort`, so the profile keeps its own order.

(New entries do get a position: first if the section's order was set by hand, otherwise last. See `sorter()` in the merge.)

### Bullets in a different order: shown as a change

Bullets are different. They're stored as one text field with one bullet per line, so the server compares the whole field: if the order differs, the text differs and the entry shows as **~ Changed**. That's accurate, because the merge writes the resume's bullets in the resume's order.

The way the move is drawn is less clear. The line comparison only knows "kept", "removed" and "added", not "moved". The longest shared run stays plain and the moved bullet shows as removed in one place and added in another:

```
In your profile                 From the resume
  • A one                         • [C three]      ← highlighted as added
  • B two                         • A one
  • [C three]  ← highlighted      • B two
                 as removed
```

When two bullets swap, one of them stays plain and the other shows as removed and added:

```
  • [A one]                       • B two
  • B two                         • [A one]
```

If a bullet is both moved **and** edited, its old and new versions land in different gaps, so they aren't paired. The whole line is highlighted on each side instead of just the edited words.

So with reordered bullets, the card is right that something changes, but it makes the change look bigger than it is. It shows a removal and an addition where nothing was rewritten.

## Known limits

- **Matching is copied, not shared.** The rules in `profile-import-changes.ts` copy `profile-import-apply.ts`. If one changes without the other, the card stops describing the merge.
- **Moves aren't detected.** A moved bullet shows as removed and added (see above). A move-aware diff could detect a line that is removed in one place and added unchanged in another, and show it as "moved" instead.
- **Renames are only guessed.** A changed key makes a new entry plus a kept or removed one. A shared company or school is pointed out; a renamed project, certification or reference isn't.
- **Basics and languages aren't compared.** Skills, the headline and the summary appear only for Replace, as what it clears.
- **Exact text.** Case and punctuation differences are changes. That matches the merge, but small differences like a trailing full stop still get a highlight.
- **Repeated text.** LCS pairs the first matching item it finds, so when the same word or bullet appears several times, the highlighted copy may not be the one a person would pick. The result is still a correct difference, just not always the most natural one.
- **Size.** LCS takes time and memory proportional to the length of one text times the other. Fine for resume fields (tens of words, a handful of bullets), not meant for long documents.
- **If the comparison fails**, the card doesn't appear; Merge and Replace still work.

## Tests

- `src/lib/text-diff.test.ts`: word and line differences, blank sides, whitespace.
- `src/lib/profile-import-changes.db.test.ts`: matching, changed fields, dates, volunteering, empty profile.
- `src/app/(app)/profile/import/profile-import.test.tsx`: counts, signs, the two columns, the Merge/Replace switch.
- `e2e/profile-import.spec.ts`: the card end to end, a changed role side by side, and Replace marking entries removed.
