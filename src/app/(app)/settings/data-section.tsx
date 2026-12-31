"use client";

import { upload } from "@vercel/blob/client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { DownloadPdfButton } from "@/components/documents/download-pdf-button";
import { toast } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select } from "@/components/ui/select";
import { Toggle } from "@/components/ui/toggle";
import { useTrackSave } from "@/components/save-tracker";
import { useJob } from "@/hooks/use-job";
import { IMPORT_MAX_BYTES } from "@/lib/import-limits";
import { stagedImportPath } from "@/lib/import-staging";
import type { JobView } from "@/lib/jobs/runner";
import { PRIVACY_URL } from "@/lib/repository";
import { downloadFrom } from "@/lib/save-file";
import { JOB_RETENTION_OPTIONS } from "@/lib/settings";

import { deleteEverything, restoreFromBackup, startZippingPdfs, updateSettings } from "./actions";
import { SettingsSectionIntro } from "./settings-screen";

type ZipResult = { file: string; fileName: string; documents: number };
/** Nightly backups (E10-7) as the server sees them. */
export type BackupStatus = {
  on: boolean;
  retentionDays: number;
  /** Where they're kept, in words: "private Blob storage". */
  where: string;
  /** "today at 03:00", or null before the first one. */
  lastRun: string | null;
  /** Why the last one failed, if it did. */
  problem: string | null;
};

/** A backup in Blob storage (issue #12), as the page lists it: its name and when it was written, in ISO time. */
export type BackupFile = { name: string; modified: string };

/** Every zone Intl knows, with the Owner's own first when it isn't one of them. */
const timeZones = (current: string) => {
  const known = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return known.includes(current) ? known : [current, ...known];
};

type Summary = { applications: number; roles: number; skills: number; themes: number; notes: number };
/** An import: the file itself, or the path of one staged in Blob storage (A9). */
type ImportSource = File | string;
type Preview = { source: ImportSource; incoming: Summary; current: Summary; exportedAt: string };

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** "8 applications, 3 roles, 12 skills and 1 custom theme" */
function describe({ applications, roles, skills, themes }: Summary): string {
  const parts = [count(applications, "application", "applications"), count(roles, "role", "roles"), count(skills, "skill", "skills")];
  if (themes > 0) parts.push(count(themes, "custom theme", "custom themes"));
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** An import request's answer: the JSON, or a plain error. */
async function send(source: ImportSource, preview: boolean): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  try {
    const params = new URLSearchParams();
    if (preview) params.set("preview", "1");
    if (typeof source === "string") params.set("blob", source);
    const query = params.toString();
    const response = await fetch(`/api/import${query ? `?${query}` : ""}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof source === "string" ? undefined : source,
    });
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.status === 413) return { ok: false, error: typeof body?.error === "string" ? body.error : "That file is too big for this server to accept." };
    if (!response.ok || !body) return { ok: false, error: typeof body?.error === "string" ? body.error : "The import didn't work. Try again." };
    return { ok: true, data: body };
  } catch {
    return { ok: false, error: "You seem to be offline. Try again when you're connected." };
  }
}

/**
 * Settings → Data and backups (E10-4 to E10-8, SET-10, SET-11): take everything
 * out, bring it back, keep backups, or delete it all.
 */
export function DataSection({
  hasApiKey,
  exportName,
  backups,
  backupFiles = [],
  jobRetentionHours,
  timeZone,
  ownerTimeZone,
}: {
  hasApiKey: boolean;
  exportName: string;
  backups: BackupStatus;
  /** The backups kept in Blob storage, newest first. */
  backupFiles?: BackupFile[];
  /** How long finished background jobs are kept. */
  jobRetentionHours: number;
  /** The Owner's time zone, where "at night" is worked out (A5). */
  timeZone: string;
  /** The zone saved in Settings, or null when the Owner has none yet: then the browser's is taken. */
  ownerTimeZone?: string | null;
}) {
  const [includeKey, setIncludeKey] = useState(false);
  const router = useRouter();
  const track = useTrackSave();
  const [nightly, setNightly] = useState(backups.on);
  const [retention, setRetention] = useState(jobRetentionHours);
  const [zone, setZone] = useState(timeZone);
  const fileInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [importing, setImporting] = useState(false);
  const [zipJob, setZipJob] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  // Issue #12: a backup chosen to restore, once confirmed, and the restore under way.
  const [replacing, setReplacing] = useState<BackupFile | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);

  // E10-5: follow the zip; when it's ready, offer it.
  const zip = useJob<ZipResult>(zipJob, 0, (job: JobView<ZipResult>) => {
    if (job.status === "FAILED") toast(job.error ?? "The zip couldn't be made. Try again.");
    if (job.status === "DONE" && job.result) {
      toast(`${job.result.fileName} is ready.`, {
        action: { label: "Download", onClick: () => downloadFrom(`/api/downloads/${job.id}`) },
      });
    }
  });
  const zipping = starting || (zip !== null && zip.status !== "DONE" && zip.status !== "FAILED");

  // E10-6: read the file, say what it replaces, and only then import. A file too
  // big for a request body goes to Blob storage first (A9), and is read from there.
  const chooseFile = async (file: File | undefined) => {
    if (fileInput.current) fileInput.current.value = "";
    if (!file) return;
    setImporting(true);
    let source: ImportSource = file;
    if (file.size > IMPORT_MAX_BYTES) {
      try {
        const pathname = stagedImportPath(crypto.randomUUID());
        await upload(pathname, file, { access: "private", handleUploadUrl: "/api/import/upload", contentType: "application/json" });
        source = pathname;
      } catch {
        setImporting(false);
        return toast("That file couldn't be uploaded. Try again.");
      }
    }
    const result = await send(source, true);
    setImporting(false);
    if (!result.ok) return toast(result.error);
    setPreview({ source, ...(result.data as Omit<Preview, "source">) });
  };

  const runImport = async (source: ImportSource) => {
    setImporting(true);
    toast("Backing up your data, then importing…");
    const result = await send(source, false);
    setImporting(false);
    if (!result.ok) return toast(result.error);
    toast(`Imported. Your previous data is backed up as ${String(result.data.backup)}.`);
    router.refresh();
  };

  const restoreBackup = async (name: string) => {
    setReplacing(null);
    setRestoring(name);
    toast("Backing up your data, then restoring…");
    const result = await restoreFromBackup({ name });
    setRestoring(null);
    if (!result.ok) return toast(result.error);
    toast(`Restored. Your previous data is backed up as ${result.data.backup}.`);
    router.refresh();
  };

  const switchBackups = (on: boolean) => {
    setNightly(on);
    void track(updateSettings({ nightlyBackup: on })).then((result) => {
      if (!result.ok) {
        setNightly(!on);
        toast(result.error);
      }
    });
  };

  const changeRetention = (hours: number) => {
    const before = retention;
    setRetention(hours);
    void track(updateSettings({ jobRetentionHours: hours })).then((result) => {
      if (!result.ok) {
        setRetention(before);
        toast(result.error);
      }
    });
  };

  const changeTimeZone = (next: string) => {
    const before = zone;
    setZone(next);
    void track(updateSettings({ timeZone: next })).then((result) => {
      if (!result.ok) {
        setZone(before);
        toast(result.error);
      }
    });
  };

  // Opened before any page told the server the browser's zone: take it now, the first time (A5).
  useEffect(() => {
    if (ownerTimeZone !== null) return;
    const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!browser) return;
    void updateSettings({ timeZone: browser }).then((result) => {
      if (result.ok) setZone(browser);
    });
    // Once, on opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const zipAll = async () => {
    setStarting(true);
    const result = await startZippingPdfs({});
    setStarting(false);
    if (!result.ok) return toast(result.error);
    setZipJob(result.data.jobId);
    toast(`Zipping ${result.data.documents} documents. This takes a moment.`);
  };

  return (
    <>
      <SettingsSectionIntro title="Data and backups">
        Everything you enter lives in your own database, and nothing is sold: there&apos;s no one to sell it to. What leaves it depends on the
        services you turn on, such as your AI provider, job sources and Google. The{" "}
        <a href={PRIVACY_URL} target="_blank" rel="noreferrer" className="underline underline-offset-2">
          privacy page
        </a>{" "}
        lists them all.
      </SettingsSectionIntro>
      <Card padding="none" className="flex flex-col px-7 pt-1.5 pb-2.5">
        <DataRow
          title="Export everything"
          description="Profile, applications, documents and themes in one JSON file. Handy for backups or moving servers."
          action={
            <DownloadPdfButton
              variant="secondary"
              size="sm"
              href={`/api/export${includeKey ? "?apiKey=1" : ""}`}
              held={false}
              progress={`Preparing ${exportName}…`}
            >
              Export
            </DownloadPdfButton>
          }
        >
          {hasApiKey && (
            <Checkbox
              className="pt-1"
              label="Include my API keys"
              checked={includeKey}
              onChange={(event) => setIncludeKey(event.target.checked)}
              hint={
                includeKey
                  ? "Your API keys (AI provider and job search) go into the file in plain text, so anyone with the file can use them. Keep it somewhere safe."
                  : "Left out by default: another server couldn't read the encrypted copy anyway."
              }
            />
          )}
        </DataRow>
        <DataRow
          title="Download all PDFs"
          description="Every tailored resume and cover letter, zipped and sorted by company."
          action={
            <Button variant="secondary" size="sm" busy={zipping} onClick={() => !zipping && void zipAll()}>
              {zipping ? "Zipping…" : "Download"}
            </Button>
          }
        >
          {zipping && zip?.step && (
            <p role="status" className="text-meta text-muted">
              {zip.step}…
            </p>
          )}
          {zip?.status === "DONE" && zip.result && (
            <p>
              <a href={`/api/downloads/${zip.id}`} download className={buttonClassName("text", "sm", "underline underline-offset-2")}>
                Download {zip.result.fileName}
              </a>
            </p>
          )}
        </DataRow>
        <DataRow
          title="Import"
          description="Restore from an export file. Your current data is backed up first."
          action={
            <>
              <input
                ref={fileInput}
                type="file"
                accept="application/json,.json"
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(event) => void chooseFile(event.target.files?.[0])}
              />
              <Button variant="secondary" size="sm" busy={importing} onClick={() => !importing && fileInput.current?.click()}>
                {importing ? "Importing…" : "Choose file"}
              </Button>
            </>
          }
        />
        <DataRow
          title="Your time zone"
          description="Nightly backups and the job agent's daily run happen at night in this zone. The first time you open Settings, it's your browser's."
          action={
            <Select aria-label="Your time zone" value={zone} onChange={(event) => changeTimeZone(event.target.value)}>
              {timeZones(zone).map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </Select>
          }
        />
        <DataRow
          title="Keep task data for"
          description="What the AI was given and wrote for a task: a posting, your resume's text, drafts you didn't turn into an application. It's kept for reloads and Undo, then deleted. Applications keep their own documents until you delete them."
          action={
            <Select
              aria-label="Keep task data for"
              value={retention}
              onChange={(event) => changeRetention(Number(event.target.value))}
            >
              {JOB_RETENTION_OPTIONS.map((option) => (
                <option key={option.hours} value={option.hours}>
                  {option.label}
                </option>
              ))}
            </Select>
          }
        />
        <div className="flex flex-col gap-2 border-t border-line py-4">
          <Toggle
            label="Nightly backups"
            description={
              nightly
                ? `Kept for ${backups.retentionDays} days in ${backups.where}. ${
                    backups.lastRun ? `Last one ran ${backups.lastRun}.` : "The first one runs tonight at 03:00."
                  }`
                : "Off. You'll only have what you export yourself."
            }
            checked={nightly}
            onCheckedChange={switchBackups}
          />
          {nightly && backups.problem && (
            <p role="alert" className="rounded-control bg-danger-surface px-3 py-2 text-meta text-error">
              The last backup failed: {backups.problem}
            </p>
          )}
        </div>
        <DataRow
          title="Backups"
          description={`Kept for ${backups.retentionDays} days in ${backups.where}. Download one, or restore it in place of your current data.`}
          action={null}
        >
          {backupFiles.length === 0 ? (
            <p className="text-meta text-muted">No backups yet.</p>
          ) : (
            <ul aria-label="Backups" className="flex flex-col divide-y divide-line">
              {backupFiles.map((file) => (
                <li key={file.name} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <div className="flex min-w-0 flex-col">
                    <span className="text-control">{whenWritten(file.modified, timeZone)}</span>
                    <span className="break-all font-mono text-meta text-muted">{file.name}</span>
                  </div>
                  <div className="flex flex-none gap-1">
                    <a
                      href={`/api/backups/${file.name}`}
                      download
                      aria-label={`Download ${file.name}`}
                      className={buttonClassName("text", "sm")}
                    >
                      Download
                    </a>
                    <Button
                      variant="text"
                      size="sm"
                      aria-label={`Restore ${file.name}`}
                      busy={restoring === file.name}
                      aria-disabled={restoring !== null || undefined}
                      onClick={() => !restoring && setReplacing(file)}
                    >
                      {restoring === file.name ? "Restoring…" : "Restore…"}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </DataRow>
      </Card>
      <DangerZone />
      {replacing && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setReplacing(null)}
          title="Restore this backup?"
          description={
            <>
              Your data is replaced by this backup, from {whenWritten(replacing.modified, timeZone, { dateOnly: true })}. Your current data is
              backed up first.
            </>
          }
          confirmLabel="Restore and replace"
          onConfirm={() => void restoreBackup(replacing.name)}
        />
      )}
      {preview && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setPreview(null)}
          title="Replace everything with this export?"
          description={
            <>
              The file, exported {new Date(preview.exportedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}, has{" "}
              {describe(preview.incoming)}. It replaces your profile, settings and {describe(preview.current)}. Your current data is
              backed up first.
            </>
          }
          confirmLabel="Import and replace"
          onConfirm={() => void runImport(preview.source)}
        />
      )}
    </>
  );
}

/** When a backup was written, in the Owner's time zone: "28 Sep 2026, 03:00", or the date alone. */
function whenWritten(iso: string, timeZone: string, { dateOnly = false }: { dateOnly?: boolean } = {}): string {
  const date = new Date(iso);
  return dateOnly
    ? date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone })
    : date.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone });
}

/** One row of the data card: what it does on the left, its control on the right. */
function DataRow({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description: ReactNode;
  action: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 border-t border-line py-4 first:border-t-0">
      <div className="flex flex-wrap items-center gap-5">
        <div className="flex min-w-[220px] flex-1 flex-col gap-[3px]">
          <h3 className="text-field">{title}</h3>
          <p className="text-meta text-muted">{description}</p>
        </div>
        <div className="flex-none">{action}</div>
      </div>
      {children}
    </div>
  );
}

const CONFIRMATION = "DELETE";

/** "Delete everything" (E10-8, SET-11): typed confirmation, then gone for good. */
function DangerZone() {
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);
  const ready = typed === CONFIRMATION;

  const deleteAll = async () => {
    if (!ready) return toast("Type DELETE in capitals to confirm.");
    setDeleting(true);
    // On success the action takes you to the empty dashboard.
    const result = await deleteEverything({ confirm: CONFIRMATION });
    setDeleting(false);
    if (result && !result.ok) toast(result.error);
  };

  return (
    <section
      aria-labelledby="danger-heading"
      className="flex flex-col gap-3.5 rounded-panel border border-danger-line bg-danger-surface px-7 py-[22px]"
    >
      <div className="flex flex-col gap-1">
        <h3 id="danger-heading" className="text-[15px] font-medium text-error-strong">
          Delete everything
        </h3>
        <p className="text-control text-muted">
          Removes your profile, all applications and documents, Leads, your settings and the backups from this server. This can&apos;t
          be undone, so export first if you might want it back. Exports don&apos;t include Leads.
        </p>
      </div>
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <input
            aria-label="Type DELETE to confirm"
            placeholder="Type DELETE to confirm"
            // Opened on request, so the box takes focus.
            autoFocus
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void deleteAll();
              else if (event.key === "Escape") setConfirming(false);
            }}
            className="min-w-0 flex-[1_1_200px] rounded-control border border-line-input bg-input px-3 py-2.5 font-mono text-[13.5px] focus-visible:border-error-strong focus-visible:outline-offset-0"
          />
          <Button
            variant="danger"
            size="sm"
            busy={deleting} aria-disabled={!ready || undefined}
            onClick={() => !deleting && void deleteAll()}
            className={ready ? undefined : "bg-danger-disabled hover:bg-danger-disabled"}
          >
            {deleting ? "Deleting…" : "Delete for good"}
          </Button>
          <Button
            variant="text"
            size="sm"
            className="px-3!"
            onClick={() => {
              setConfirming(false);
              setTyped("");
            }}
          >
            Cancel
          </Button>
        </div>
      ) : (
        <div>
          <Button variant="danger-outline" size="sm" onClick={() => setConfirming(true)}>
            Delete everything…
          </Button>
        </div>
      )}
    </section>
  );
}
