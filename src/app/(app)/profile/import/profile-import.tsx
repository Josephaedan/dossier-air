"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { PageHeader } from "@/components/page-header";
import { toast, toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import type { AiProvider } from "@/generated/prisma/enums";
import { useJob } from "@/hooks/use-job";
import { providerOption } from "@/lib/ai/provider-options";
import { retry } from "@/lib/jobs/actions";
import type { ImportProfileResult } from "@/lib/jobs/import-profile";
import { messages } from "@/lib/messages";
import type { EntryChange, FieldChange, ImportChanges, SectionChanges } from "@/lib/profile-import-changes";
import { diffLines, diffWords, type DiffLine, type DiffPart } from "@/lib/text-diff";
import { citationText } from "@/lib/citation";
import { BASICS_FIELDS, formatDateRange, formatMonthYear, languageLevelLabel, type BasicsField } from "@/lib/profile";
import { BASICS_LABELS, IMPORT_PROFILE_STEPS, importCounts, type ImportedProfile, type ImportMode } from "@/lib/profile-import";

import { JobProgress, jobStep } from "../../new/job-progress";
import { applyProfileImport, discardProfileImport, profileImportChanges } from "../actions";
import { levelRange } from "@/lib/profile-levels";
import { LevelsPicker, type LevelChoice } from "../levels-field";


/**
 * Import a profile from a resume file (E4-10) or a Google Doc (D1): choose a PDF, Word or Markdown file, or paste a Google Docs link, wait
 * while the AI sorts its text, then look at everything it found and merge it
 * into the profile or replace the profile with it. Nothing goes into the
 * profile before; the reading is deleted once it's used or set aside.
 */
export function ProfileImport({
  profileId,
  profileName,
  needsLevels = false,
  aiReady,
  googleConnected = false,
  provider,
  initialJobId,
  keptFor,
  inGuide = false,
}: {
  /** The profile it goes into (E24-1), and its name when there's more than one to choose from (E24-2). */
  profileId: string;
  profileName?: string;
  /** Whether it has no levels yet (E24-3): the reading's guess is shown to confirm, and taken. */
  needsLevels?: boolean;
  aiReady: boolean;
  provider: AiProvider;
  initialJobId: string | null;
  /** How long an unused reading is kept (Settings → Data and backups), e.g. "24 hours". */
  keptFor: string;
  /** Whether Google is connected, so a Google Doc can be read (D1). */
  googleConnected?: boolean;
  /** Inside the setup guide (E21-6): no page header, and on to the guide's last step once it's in. */
  inGuide?: boolean;
}) {
  const router = useRouter();
  const [jobId, setJobId] = useState(initialJobId);
  const [revision, setRevision] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [link, setLink] = useState("");
  // A reading that needs the Owner to allow reading Google Docs first (D1): what to say, and where to allow it.
  const [docsAsk, setDocsAsk] = useState<{ message: string; href: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  // Which of the two is under way: many rows are written, so it takes a while (#86).
  const [applying, setApplying] = useState<ImportMode | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [chosenLevels, setLevels] = useState<LevelChoice | null>(null);
  // What the reading would change in this profile (D2), kept with the reading it's for.
  const [changes, setChanges] = useState<{ jobId: string; changes: ImportChanges | null } | null>(null);
  // Which of the two the change card previews; the buttons at the end follow it, so what's previewed is what's offered first.
  const [previewMode, setPreviewMode] = useState<ImportMode>("merge");
  const job = useJob<ImportProfileResult>(jobId, revision);
  // The reading's guess fills the picker (E24-3) until the user changes it.
  const guessed = job?.status === "DONE" ? job.result?.profile.levels : null;
  const levels: LevelChoice = chosenLevels ?? guessed ?? { from: "", to: "" };
  const fileId = useId();

  const phase = !jobId ? "choose" : job?.status === "DONE" && job.result ? "preview" : "reading";

  // Compared with the profile once the reading is done: what the merge would change, as the server works it out (D2).
  useEffect(() => {
    if (phase !== "preview" || !jobId) return;
    let current = true;
    void profileImportChanges({ profileId, jobId }).then((result) => {
      if (current && result.ok) setChanges({ jobId, changes: result.data });
    });
    return () => {
      current = false;
    };
  }, [phase, profileId, jobId]);

  // E11-3: each phase replaces the last one's controls, so focus goes to its heading.
  const area = useRef<HTMLDivElement>(null);
  const shownPhase = useRef(phase);
  useEffect(() => {
    if (shownPhase.current === phase) return;
    shownPhase.current = phase;
    area.current?.querySelector<HTMLElement>("h2[tabindex], input[type=file]")?.focus();
  }, [phase]);

  // The page this import is on: where Google sends the Owner back to, and where a reading is followed from.
  const here = inGuide ? "/welcome?step=profile" : `/profile/import?profile=${profileId}`;
  const follow = (id: string | null) => {
    setJobId(id);
    router.replace(id ? `${here}&job=${id}` : here);
  };

  // "Choose another file": the reading goes, with the resume's text.
  const startOver = () => {
    if (jobId) void discardProfileImport({ jobId });
    follow(null);
  };

  async function read() {
    const pasted = link.trim();
    if (!file && !pasted) return toast("Choose your resume file first.");
    // One source only: a file and a link together would leave one of them silently unread.
    if (file && pasted) return toast("Choose either your resume file or a Google Docs link, not both.");
    setUploading(true);
    setDocsAsk(null);
    try {
      // A pasted link is read through Google; otherwise the file is sent as it is.
      const response = pasted
        ? await fetch("/api/profile/import/google-doc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ link: pasted }) })
        : await fetch("/api/profile/import", {
            method: "POST",
            body: file,
            headers: { "content-type": file!.type || "application/octet-stream" },
          });
      const body = (await response.json().catch(() => null)) as { jobId?: string; error?: string; allow?: string } | null;
      if (!response.ok || !body?.jobId) {
        // The permission comes back to the page this import is on (D1).
        if (body?.allow) return setDocsAsk({ message: body.error ?? messages.unexpected, href: `/api/google/connect?scopes=${body.allow}&return=${encodeURIComponent(here)}` });
        return toast(body?.error ?? messages.unexpected);
      }
      follow(body.jobId);
    } catch {
      toast(messages.offline);
    } finally {
      setUploading(false);
    }
  }

  async function apply(mode: ImportMode) {
    if (!jobId) return;
    const range = levelRange(levels.from, levels.to);
    if (needsLevels && !range) return void toast("Choose the levels this profile is for.");
    setApplying(mode);
    try {
      const result = toastResult(await applyProfileImport({ profileId, jobId, mode, ...(needsLevels && range ? { levels: range } : {}) }));
      if (!result.ok) return setApplying(null);
    } catch {
      setApplying(null);
      return toast(messages.offline);
    }
    // Still under way until the profile opens in place of this page.
    router.push(inGuide ? "/welcome?step=done" : `/profile?profile=${profileId}`);
  }

  return (
    <>
      {!inGuide && (
        <PageHeader
          breadcrumb={[{ label: "Profile", href: `/profile?profile=${profileId}` }, { label: "Import from a resume" }]}
          title="Import from a resume"
          description={`${profileName ? `Fill “${profileName}” from a resume you already have.` : "Start your profile from a resume you already have."} Nothing goes into your profile until you've seen what was found. The file's text is deleted once you've chosen, or after ${keptFor} if you don't.`}
          actions={
            <Link href={`/profile?profile=${profileId}`} className={buttonClassName("secondary")}>
              Back to your profile
            </Link>
          }
        />
      )}
      <div ref={area} className={inGuide ? "flex flex-col gap-6" : "flex max-w-[816px] flex-col gap-6 px-10 pb-20"}>
        {phase === "choose" && (
          <Card className="flex flex-col items-start gap-5">
            {!aiReady && (
              <p role="note" className="rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
                No AI provider is set up yet, so nothing can read the resume.{" "}
                <Link href={inGuide ? "/welcome?step=ai" : "/settings?section=ai"} className="font-medium text-warning underline underline-offset-2">
                  {inGuide ? "Choose one in the AI step" : "Choose one in Settings → AI provider"}
                </Link>
              </p>
            )}
            {aiReady && (
              <p role="note" className="rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
                The resume&apos;s text, contact details included, is sent to {providerOption(provider).vendor ?? "your AI server"} to sort
                it into your profile.
              </p>
            )}
            <div className="flex flex-col gap-2">
              <label htmlFor={fileId} className="text-label text-muted">
                Your resume, as PDF, Word (.docx) or Markdown (.md)
              </label>
              <input
                id={fileId}
                type="file"
                accept=".pdf,.docx,.md,.markdown,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/markdown,text/plain"
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                className="text-sm file:mr-3 file:rounded-control file:border file:border-line-control file:bg-input file:px-3 file:py-2 file:text-sm file:text-ink hover:file:border-line-strong"
              />
            </div>
            <div className="flex w-full flex-col gap-2">
              <Input
                label="Or a Google Docs link"
                type="url"
                placeholder="https://docs.google.com/document/d/…"
                value={link}
                onChange={(event) => setLink(event.target.value)}
                hint={
                  googleConnected
                    ? "The Doc is read through your Google account. Nothing else is fetched."
                    : "Google isn't connected. To use a Doc, download it as a PDF (File → Download → PDF) and upload that above instead."
                }
              />
              {docsAsk && (
                <p role="note" className="rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
                  {docsAsk.message}{" "}
                  <a href={docsAsk.href} className="font-medium text-warning underline underline-offset-2">
                    Allow reading Google Docs
                  </a>
                </p>
              )}
            </div>
            <Button busy={uploading} aria-disabled={!aiReady || (!file && !link.trim()) || undefined} onClick={() => void (aiReady && !uploading ? read() : undefined)}>
              {uploading ? "Sending…" : "Read my resume →"}
            </Button>
          </Card>
        )}

        {phase === "reading" && (
          <JobProgress
            title="Reading your resume…"
            steps={IMPORT_PROFILE_STEPS}
            current={jobStep(IMPORT_PROFILE_STEPS, job)}
            error={job?.status === "FAILED" ? job.error : null}
            onRetry={() => void retry({ id: jobId! }).then((result) => toastResult(result).ok && setRevision((count) => count + 1))}
            onBack={startOver}
            backLabel="← Choose another file"
          />
        )}

        {phase === "preview" && job?.result && (
          <>
            {/* What would change comes first: on a re-import it's what the choice turns on. */}
            {changes?.jobId === jobId && changes.changes && <Changes changes={changes.changes} mode={previewMode} onModeChange={setPreviewMode} />}
            <Preview profile={job.result.profile} />
            {needsLevels && (
              <Card className="flex flex-col gap-3">
                <h3 className="text-[15px] font-medium">The levels this profile is for</h3>
                <p className="text-meta text-pretty text-muted">
                  {job.result.profile.levels ? "Guessed from the roles in the resume. Change them if they're off." : "The resume has no roles to guess them from: choose them."}
                </p>
                <LevelsPicker value={levels} onChange={setLevels} />
              </Card>
            )}
            <Card className="flex flex-col gap-4">
              <p className="text-sm text-muted">
                <strong className="font-medium text-ink">Merge</strong> adds all this to your profile; where your profile already has the same
                detail, role, degree or reference, what the resume says wins. <strong className="font-medium text-ink">Replace</strong> clears your
                profile first.
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  variant={previewMode === "merge" ? "primary" : "secondary"}
                  busy={applying === "merge"}
                  aria-disabled={applying !== null || undefined}
                  onClick={() => void (applying ? undefined : apply("merge"))}
                >
                  {applying === "merge" ? "Merging…" : "Merge into my profile"}
                </Button>
                <Button
                  variant={previewMode === "replace" ? "primary" : "secondary"}
                  busy={applying === "replace"}
                  aria-disabled={applying !== null || undefined}
                  onClick={() => !applying && setConfirmReplace(true)}
                >
                  {applying === "replace" ? "Replacing…" : "Replace my profile…"}
                </Button>
                <Button variant="text" aria-disabled={applying !== null || undefined} onClick={() => !applying && startOver()}>
                  Choose another file
                </Button>
              </div>
              <p role="status" className="text-meta text-muted empty:hidden">
                {applying && `${applying === "merge" ? "Adding what was read to your profile" : "Clearing your profile and filling it from the resume"}. This can take up to a minute; keep this page open.`}
              </p>
            </Card>
            <ConfirmDialog
              open={confirmReplace}
              onOpenChange={setConfirmReplace}
              title="Replace your profile?"
              description="This profile's headline, summary, skills, roles, projects, education, certifications, publications and references are removed first; then it holds what was read from the resume. The basics and languages your profiles share take what the resume says and keep the rest. Sections you made and your facts stay. Your applications and their documents stay as they are."
              confirmLabel="Replace my profile"
              onConfirm={() => void apply("replace")}
            />
          </>
        )}
      </div>
    </>
  );
}

type ChangeKind = "added" | "changed" | "kept" | "removed";

// Marked like a diff (D2): a sign and a colour for each kind, and a word for screen readers.
// Kept entries take a neutral dot rather than "=", which reads as "the same in both".
const KINDS: Record<ChangeKind, { sign: string; word: string; row: string; badge: string }> = {
  added: { sign: "+", word: "New", row: "border-success/30 bg-change", badge: "bg-success text-card" },
  changed: { sign: "~", word: "Changed", row: "border-warning/30 bg-warning-surface", badge: "bg-warning text-card" },
  kept: { sign: "·", word: "Kept", row: "border-dashed border-line-field bg-hover text-muted", badge: "border-[1.5px] border-muted text-muted" },
  removed: { sign: "−", word: "Removed", row: "border-danger/30 bg-danger-surface", badge: "bg-danger text-card" },
};

function Sign({ kind }: { kind: ChangeKind }) {
  return (
    <span aria-hidden className={`grid size-5 flex-none place-items-center rounded-[5px] font-mono text-[13px] leading-none font-semibold ${KINDS[kind].badge}`}>
      {KINDS[kind].sign}
    </span>
  );
}

const SECTIONS = [
  ["experience", "Experience", "company"],
  ["projects", "Projects", null],
  ["education", "Education", "school"],
  ["certifications", "Certifications", null],
  ["publications", "Publications", null],
  ["references", "References", null],
] as const;

/** A changed entry as a replace sees it: the fields the resume says differently, then those it leaves blank, which a replace empties. */
function forReplace(section: SectionChanges): EntryChange[] {
  const entries = section.changed.map((entry) => ({ ...entry, fields: [...entry.fields] }));
  for (const cleared of section.cleared) {
    const entry = entries.find((other) => other.title === cleared.title);
    if (entry) entry.fields.push(...cleared.fields);
    else entries.push(cleared);
  }
  return entries;
}

/** Whether a replace would do anything a merge wouldn't. */
function replaceDiffers(changes: ImportChanges): boolean {
  const also = changes.replaceAlso;
  return (
    SECTIONS.some(([key]) => changes[key].missing.length + changes[key].cleared.length > 0) ||
    Boolean(also.headline || also.summary) ||
    also.skills.length + also.order.length > 0
  );
}

/**
 * What the import would change in the profile, entry by entry (D2), marked like a diff:
 * new, changed (the profile's value beside the resume's), and what the resume lacks,
 * which a merge keeps and a replace removes. The Preview switch shows either; it's
 * the same choice as the buttons at the end, which follow it, and it applies nothing.
 */
function Changes({ changes, mode, onModeChange }: { changes: ImportChanges; mode: ImportMode; onModeChange: (mode: ImportMode) => void }) {
  const switchId = useId();
  const replace = mode === "replace";
  const differs = replaceDiffers(changes);
  const sections = SECTIONS.map(([key, title, shared]) => {
    const section = changes[key];
    return { key, title, shared, section, changed: replace ? forReplace(section) : section.changed };
  });
  const shown = sections.filter(({ section, changed }) => section.added.length + changed.length + section.missing.length > 0);
  const total = (pick: (entry: (typeof sections)[number]) => unknown[]) => sections.reduce((sum, entry) => sum + pick(entry).length, 0);
  const counts: [ChangeKind, number, string][] = [
    ["added", total(({ section }) => section.added), "new"],
    ["changed", total(({ changed }) => changed), "changed"],
    [replace ? "removed" : "kept", total(({ section }) => section.missing), replace ? "removed" : "kept, not in the resume"],
  ];
  const also = changes.replaceAlso;
  const cleared: [string, string][] = [
    ...(also.headline ? [["Headline", also.headline] as [string, string]] : []),
    ...(also.summary ? [["Summary", also.summary] as [string, string]] : []),
    ...(also.skills.length > 0 ? [[also.skills.length === 1 ? "Skill" : "Skills", also.skills.join(", ")] as [string, string]] : []),
    ...also.order.map((section): [string, string] => [`${section} order`, "Your own order; by date again after a replace"]),
  ];
  return (
    <Card className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 className="font-serif text-section">What would change in your profile</h2>
        <p className="text-meta text-pretty text-muted">
          Compared with the profile this goes into. Nothing changes until you choose below.
          {differs ? " Preview Merge or Replace to see what each would do." : " Merge and Replace would do the same here."}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {counts
          .filter(([, count]) => count > 0)
          .map(([kind, count, label]) => (
            <span key={kind} className={`inline-flex items-center gap-1.5 rounded-full border py-1 pr-2.5 pl-1.5 text-meta font-medium ${KINDS[kind].row}`}>
              <Sign kind={kind} />
              <span>
                {count} {label}
              </span>
            </span>
          ))}
        {differs && (
          <div className="ml-auto flex items-center gap-2">
            <span id={switchId} className="text-meta text-muted">
              Preview
            </span>
            <div role="group" aria-labelledby={switchId} className="inline-flex rounded-control border border-line-field p-0.5">
              {(["merge", "replace"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={mode === option}
                  onClick={() => onModeChange(option)}
                  className={`rounded-[6px] px-3 py-1.5 text-meta font-medium ${mode === option ? "bg-selected text-ink" : "text-muted hover:text-ink"}`}
                >
                  {option === "merge" ? "Merge" : "Replace"}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      {shown.length === 0 && cleared.length === 0 && <p className="text-sm text-muted">Every entry in the resume is already in your profile as it is.</p>}
      {/* Plain labels rather than headings: the preview has a heading per section. */}
      {shown.map(({ key, title, shared, section, changed }) => (
        <div key={key} className="flex flex-col gap-2 border-t border-line pt-4">
          <p className="text-[15px] font-medium">{title}</p>
          <ul className="flex flex-col gap-2">
            {changed.map((entry) => (
              <ChangedEntry key={entry.title} entry={entry} />
            ))}
            {section.added.map((name) => {
              const old = section.related.find((pair) => pair.added === name)?.missing;
              return (
                <EntryRow key={name} kind="added" title={name}>
                  {old && shared && (
                    <p className="px-3 pb-2 pl-10 text-meta text-pretty text-muted">
                      Same {shared} as “{old}”, which isn&apos;t in the resume.{" "}
                      {replace ? "A replace keeps only this one." : "A merge keeps both, as separate entries."}
                    </p>
                  )}
                </EntryRow>
              );
            })}
            {section.missing.length > 0 && replace
              ? section.missing.map((name) => <EntryRow key={name} kind="removed" title={name} note="Not in the resume · removed" />)
              : section.missing.length > 0 && <KeptEntries names={section.missing} />}
          </ul>
        </div>
      ))}
      {replace && cleared.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-line pt-4">
          <p className="text-[15px] font-medium">Also cleared by a replace</p>
          <ul className="flex flex-col gap-2">
            {cleared.map(([label, value]) => (
              <EntryRow key={label} kind="removed" title={label} note={value} />
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

/** What a merge leaves alone, folded into one row: it changes nothing, so it shouldn't crowd out what does. */
function KeptEntries({ names }: { names: string[] }) {
  return (
    <li className={`overflow-hidden rounded-control border ${KINDS.kept.row}`}>
      <details>
        <summary className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm">
          <Sign kind="kept" />
          <span className="font-medium">
            {names.length} not in the resume · {names.length === 1 ? "stays" : "stay"} as {names.length === 1 ? "it is" : "they are"}
          </span>
          <span className="ml-auto text-meta">Show</span>
        </summary>
        <ul className="flex flex-col gap-1 px-3 pb-2 pl-10 text-sm">
          {names.map((name) => (
            <li key={name}>
              <span className="sr-only">{KINDS.kept.word}: </span>
              {name}
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}

function EntryHead({ kind, title, note }: { kind: ChangeKind; title: string; note?: string }) {
  return (
    <div className={`flex flex-wrap items-center gap-x-2.5 gap-y-0.5 px-3 py-2 text-sm ${KINDS[kind].row} border-0`}>
      <Sign kind={kind} />
      <span className="sr-only">{KINDS[kind].word}:</span>
      <span className={`font-medium ${kind === "removed" ? "line-through decoration-danger/60" : ""}`}>{title}</span>
      {note && <span className="ml-auto text-meta text-pretty text-muted max-sm:basis-full max-sm:pl-7.5">{note}</span>}
    </div>
  );
}

function EntryRow({ kind, title, note, children }: { kind: ChangeKind; title: string; note?: string; children?: ReactNode }) {
  return (
    <li className={`overflow-hidden rounded-control border ${KINDS[kind].row}`}>
      <EntryHead kind={kind} title={title} note={note} />
      {children}
    </li>
  );
}

function Marked({ parts, as: Mark }: { parts: DiffPart[]; as: "del" | "ins" }) {
  const mark = Mark === "del" ? "bg-danger-line" : "bg-change-line";
  return parts.map((part, index) =>
    part.changed ? (
      <Mark key={index} className={`rounded-[3px] px-0.5 no-underline ${mark}`}>
        {part.text}
      </Mark>
    ) : (
      <span key={index}>{part.text}</span>
    ),
  );
}

/** A changed entry: each field with the profile's value beside the resume's, what differs marked. */
function ChangedEntry({ entry }: { entry: EntryChange }) {
  return (
    <li className={`overflow-hidden rounded-control border ${KINDS.changed.row}`}>
      <EntryHead kind="changed" title={entry.title} note={`${entry.fields.length} ${entry.fields.length === 1 ? "field" : "fields"}`} />
      <table className="w-full table-fixed border-collapse bg-card text-sm">
        {/* On a phone the columns stack, and each cell says which side it is instead. */}
        <thead className="max-sm:hidden">
          <tr className="text-left text-[12px] text-muted">
            <th className="w-28 px-3 py-1 font-normal">
              <span className="sr-only">Field</span>
            </th>
            <th className="px-3 py-1 font-normal">In your profile</th>
            <th className="px-3 py-1 font-normal">From the resume</th>
          </tr>
        </thead>
        <tbody>
          {entry.fields.map((field) => (
            <FieldRow key={field.label} field={field} />
          ))}
        </tbody>
      </table>
    </li>
  );
}

const Side = ({ children }: { children: ReactNode }) => <span className="mb-0.5 block text-[12px] text-muted sm:hidden">{children}</span>;
const Empty = () => <span className="text-muted">Empty</span>;

function FieldRow({ field }: { field: FieldChange }) {
  const cell = "border-t border-line px-3 py-1.5 align-top max-sm:block max-sm:border-0";
  if (field.label === "Bullets") {
    const lines = diffLines(field.before, field.after);
    const list = (side: DiffLine[], as: "del" | "ins") => (
      <ul className="flex list-disc flex-col gap-0.5 pl-4">
        {side.map((line, index) => (
          <li key={index} className={line.changed ? "" : "text-muted"}>
            <Marked parts={line.parts} as={as} />
          </li>
        ))}
      </ul>
    );
    return (
      <tr className="max-sm:block">
        <th className={`${cell} text-left text-meta font-normal text-muted`}>{field.label}</th>
        <td className={`${cell} bg-danger-surface`}>
          <Side>In your profile</Side>
          {lines.before.length > 0 ? list(lines.before, "del") : <Empty />}
        </td>
        <td className={`${cell} bg-change`}>
          <Side>From the resume</Side>
          {lines.after.length > 0 ? list(lines.after, "ins") : <Empty />}
        </td>
      </tr>
    );
  }
  const words = diffWords(field.before, field.after);
  return (
    <tr className="max-sm:block">
      <th className={`${cell} text-left text-meta font-normal text-muted`}>{field.label}</th>
      <td className={`${cell} bg-danger-surface`}>
        <Side>In your profile</Side>
        {words.before.length > 0 ? <Marked parts={words.before} as="del" /> : <Empty />}
      </td>
      <td className={`${cell} bg-change`}>
        <Side>From the resume</Side>
        {words.after.length > 0 ? <Marked parts={words.after} as="ins" /> : <Empty />}
      </td>
    </tr>
  );
}

/** Everything read from the resume, with what couldn't be found in it marked. */
function Preview({ profile }: { profile: ImportedProfile }) {
  // In the order of the Basics form, whatever order the model answered in.
  const basics = BASICS_FIELDS.flatMap((field): [BasicsField, string][] => (profile.basics[field] ? [[field, profile.basics[field]]] : []));
  return (
    <Card className="flex flex-col gap-7">
      <div className="flex flex-col gap-1">
        {/* Takes focus when the preview appears (E11-3). */}
        <h2 tabIndex={-1} className="font-serif text-section">
          Here&apos;s what your resume says
        </h2>
        <p className="text-meta text-muted">{importCounts(profile)}. Anything marked “check” isn&apos;t in the file word for word.</p>
      </div>

      {profile.leftOut.length > 0 && (
        <Section title="Left out">
          <p className="text-meta text-muted">The AI gave these, but the file doesn&apos;t say them, so they aren&apos;t kept:</p>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
            {profile.leftOut.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </Section>
      )}

      {(basics.length > 0 || profile.links.length > 0) && (
        <Section title="Basics">
          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 text-sm">
            {basics.map(([field, value]) => (
              <div key={field} className="contents">
                <dt className="text-muted">{BASICS_LABELS[field]}</dt>
                <dd className="whitespace-pre-line">{value}</dd>
              </div>
            ))}
            {/* Its links (E36-1), each under what it's called. */}
            {profile.links.map((link) => (
              <div key={link.url} className="contents">
                <dt className="text-muted">{link.label}</dt>
                <dd className="break-all">{link.url}</dd>
              </div>
            ))}
          </dl>
        </Section>
      )}

      {profile.skills.length > 0 && (
        <Section title="Skills">
          <ul className="flex flex-wrap gap-2 text-sm">
            {profile.skills.map((skill) => (
              <li key={skill.name} className="rounded-full border border-line-field bg-input px-3 py-1">
                {skill.name}
                {!skill.found && (
                  <>
                    {" "}
                    <Check>not in the file</Check>
                  </>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {profile.languages.length > 0 && (
        <Section title="Languages">
          <ul className="flex flex-col gap-1 text-sm">
            {profile.languages.map((language) => (
              <li key={language.name}>
                {language.name}: {languageLevelLabel(language.level)}
                {!language.levelGiven && <span className="text-muted"> (no level given; change it any time)</span>}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {profile.experience.length > 0 && (
        <Section title="Experience">
          {profile.experience.map((entry, index) => (
            <Entry
              key={index}
              title={[entry.role, entry.company].filter(Boolean).join(" · ")}
              meta={[entry.volunteering ? "Volunteering" : "", entry.location, formatDateRange(entry)].filter(Boolean).join(" · ")}
              unverified={entry.unverified}
            >
              {entry.descriptor && <p className="text-muted italic">{entry.descriptor}</p>}
              {entry.bullets && (
                <ul className="list-disc pl-5">
                  {entry.bullets.split("\n").map((line, lineIndex) => (
                    <li key={lineIndex}>{line}</li>
                  ))}
                </ul>
              )}
              {entry.skills.length > 0 && <p className="text-muted">Skills: {entry.skills.join(" · ")}</p>}
            </Entry>
          ))}
        </Section>
      )}

      {profile.projects.length > 0 && (
        <Section title="Projects">
          {profile.projects.map((entry, index) => (
            <Entry
              key={index}
              title={entry.name}
              meta={[entry.link, formatDateRange(entry)].filter(Boolean).join(" · ")}
              unverified={entry.unverified}
            >
              {entry.bullets && (
                <ul className="list-disc pl-5">
                  {entry.bullets.split("\n").map((line, lineIndex) => (
                    <li key={lineIndex}>{line}</li>
                  ))}
                </ul>
              )}
              {entry.skills.length > 0 && <p className="text-muted">Skills: {entry.skills.join(" · ")}</p>}
            </Entry>
          ))}
        </Section>
      )}

      {profile.education.length > 0 && (
        <Section title="Education">
          {profile.education.map((entry, index) => (
            <Entry
              key={index}
              title={[entry.degree, entry.school].filter(Boolean).join(" · ")}
              meta={formatDateRange(entry)}
              unverified={entry.unverified}
            >
              {entry.notes && <p>{entry.notes}</p>}
            </Entry>
          ))}
        </Section>
      )}

      {profile.certifications.length > 0 && (
        <Section title="Certifications">
          {profile.certifications.map((entry, index) => (
            <Entry
              key={index}
              title={[entry.name, entry.issuer].filter(Boolean).join(" · ")}
              meta={formatMonthYear(entry.year, entry.month)}
              unverified={entry.unverified}
            >
              {(entry.credentialId || entry.link) && <p>{[entry.credentialId, entry.link].filter(Boolean).join(" · ")}</p>}
            </Entry>
          ))}
        </Section>
      )}

      {profile.publications.length > 0 && (
        <Section title="Publications">
          {profile.publications.map((entry, index) => (
            <Entry key={index} title={citationText(entry.citation)} meta={entry.link} unverified={entry.unverified} />
          ))}
        </Section>
      )}

      {profile.references.length > 0 && (
        <Section title="References">
          {profile.references.map((entry, index) => (
            <Entry
              key={index}
              title={entry.name}
              meta={[entry.relation, entry.company, entry.email, entry.phone].filter(Boolean).join(" · ")}
              unverified={entry.unverified}
            />
          ))}
        </Section>
      )}
    </Card>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-t border-line pt-5">
      <h3 className="text-[15px] font-medium">{title}</h3>
      {children}
    </section>
  );
}

function Entry({ title, meta, unverified, children }: { title: string; meta: string; unverified: string[]; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <p className="font-medium">
        {title}
        {unverified.length > 0 && (
          <>
            {" "}
            <Check>{unverified.map((word) => `“${word}”`).join(" and ")} not in the file</Check>
          </>
        )}
      </p>
      {meta && <p className="text-meta text-muted tabular-nums">{meta}</p>}
      {children}
    </div>
  );
}

/** "check": something the model returned that the file's text doesn't contain. */
function Check({ children }: { children: ReactNode }) {
  return (
    <span className="ml-2 rounded-full bg-warning-surface px-2 py-0.5 text-xs font-normal text-warning">
      check<span className="sr-only">: {children}</span>
    </span>
  );
}
