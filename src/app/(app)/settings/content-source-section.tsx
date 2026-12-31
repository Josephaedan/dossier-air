"use client";

import { useState } from "react";

import { useTrackSave } from "@/components/save-tracker";
import { toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { ProposalView } from "@/lib/content-source/proposals";
import type { SyncResult } from "@/lib/content-source/sync";
import type { SecretChange } from "@/lib/secrets";

import { ProposedChangesBanner } from "../profile/proposed-changes";
import { saveContentSource, syncPortfolioNow, type ContentSourceView } from "./content-source-actions";
import { SettingsSectionIntro } from "./settings-screen";

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function formatCounts(result: SyncResult): string {
  const { counts } = result;
  return [
    `${counts.experience} experience`,
    plural(counts.projects, "project"),
    `${counts.education} education`,
    plural(counts.achievements, "achievement"),
    plural(counts.technologies, "technology", "technologies"),
  ].join(", ");
}

/**
 * Settings → Public resume → Content source (ADR-0002, #22): lets the Owner
 * choose between Dossier Air (default) and a connected GitHub repository of
 * Portfolio content, save repository settings with a scoped token, and trigger
 * "Sync from portfolio".
 */
export function ContentSourceSection({ initial, proposals = null }: { initial: ContentSourceView; proposals?: ProposalView | null }) {
  const track = useTrackSave();
  const [source, setSource] = useState<"dossier" | "git">(initial.source);
  const [repo, setRepo] = useState(initial.repo);
  const [branch, setBranch] = useState(initial.branch || "main");
  const [contentPath, setContentPath] = useState(initial.contentPath);
  const [tokenState, setTokenState] = useState(initial.tokenState);
  const [tokenInput, setTokenInput] = useState("");
  const [replacingToken, setReplacingToken] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState(initial.lastSyncedAt);
  const [syncing, setSyncing] = useState(false);
  const [syncSummary, setSyncSummary] = useState<string | null>(null);
  const [syncWarnings, setSyncWarnings] = useState<string[]>([]);
  const [syncError, setSyncError] = useState<string | null>(null);

  const save = async (tokenChange?: SecretChange) => {
    const token: SecretChange =
      tokenChange ?? (tokenInput.trim() ? { action: "set", value: tokenInput.trim() } : { action: "keep" });
    const result = toastResult(await track(saveContentSource({ source, repo, branch, contentPath, token })));
    if (!result.ok) return;
    setSource(result.data.source);
    setRepo(result.data.repo);
    setBranch(result.data.branch);
    setContentPath(result.data.contentPath);
    setTokenState(result.data.tokenState);
    setLastSyncedAt(result.data.lastSyncedAt);
    setTokenInput("");
    setReplacingToken(false);
  };

  const syncNow = async () => {
    setSyncing(true);
    setSyncError(null);
    setSyncSummary(null);
    setSyncWarnings([]);
    try {
      const result = toastResult(await syncPortfolioNow({}));
      if (!result.ok) {
        setSyncError(result.error);
        return;
      }
      setLastSyncedAt(result.data.syncedAt);
      setSyncWarnings(result.data.warnings);
      setSyncSummary(`Imported ${formatCounts(result.data)} (${result.data.added} added, ${result.data.updated} updated, ${result.data.removed} removed).`);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="mt-6 flex flex-col gap-5">
      <SettingsSectionIntro title="Content source">
        Choose where your Public profile&apos;s experience, projects, education, achievements and technologies come from. Headline, Summary and Dossier-only sections always stay
        in Dossier Air.
      </SettingsSectionIntro>

      <Card className="flex flex-col gap-5">
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-label text-muted">Source</legend>
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="radio"
              name="content-source"
              value="dossier"
              aria-labelledby="content-source-dossier-label"
              aria-describedby="content-source-dossier-desc"
              checked={source === "dossier"}
              onChange={() => setSource("dossier")}
              className="mt-1"
            />
            <span className="flex flex-col">
              <span id="content-source-dossier-label" className="text-sm font-medium text-ink">Dossier Air</span>
              <span id="content-source-dossier-desc" className="text-meta text-muted">Default. Edit your profile directly here or import a resume.</span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="radio"
              name="content-source"
              value="git"
              aria-labelledby="content-source-git-label"
              aria-describedby="content-source-git-desc"
              checked={source === "git"}
              onChange={() => setSource("git")}
              className="mt-1"
            />
            <span className="flex flex-col">
              <span id="content-source-git-label" className="text-sm font-medium text-ink">Git repository</span>
              <span id="content-source-git-desc" className="text-meta text-muted">Connect a GitHub repository in Dossier Air&apos;s portfolio content format (see docs/portfolio-content-format.md).</span>
            </span>
          </label>
        </fieldset>

        {source === "git" && (
          <div className="flex flex-col gap-4 border-t border-line pt-5">
            <Input
              label="Repository"
              hint="GitHub repository as owner/repo."
              placeholder="octocat/portfolio"
              value={repo}
              onChange={(event) => setRepo(event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Branch"
                hint="Default branch to read from."
                placeholder="main"
                value={branch}
                onChange={(event) => setBranch(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
              <Input
                label="Content path"
                hint="Folder containing experience/, projects/, education/, achievements/ and technologies/."
                placeholder="content"
                value={contentPath}
                onChange={(event) => setContentPath(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </div>

            <div className="flex flex-col gap-2">
              {tokenState === "set" && !replacingToken ? (
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-sm text-ink">Token saved</span>
                  <Button variant="text" size="sm" onClick={() => setReplacingToken(true)}>
                    Replace token
                  </Button>
                  <Button variant="text" size="sm" onClick={() => void save({ action: "clear" })}>
                    Clear token
                  </Button>
                </div>
              ) : (
                <Input
                  label="Repository token"
                  hint={
                    tokenState === "unreadable"
                      ? "The saved token can't be read. Enter a new fine-grained GitHub token scoped to this repository."
                      : "Fine-grained GitHub token for this one repository only, with Contents and Pull requests permission (read and write): edits you make here go back to it as a pull request."
                  }
                  type="password"
                  placeholder="github_pat_..."
                  value={tokenInput}
                  onChange={(event) => setTokenInput(event.target.value)}
                  autoComplete="new-password"
                />
              )}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" onClick={() => void save()}>
            Save content source
          </Button>
          {source === "git" && (
            <Button variant="secondary" busy={syncing} onClick={() => void syncNow()}>
              {syncing ? "Syncing…" : "Sync from portfolio"}
            </Button>
          )}
        </div>

        {syncSummary && (
          <p role="status" className="text-meta text-ink">
            {syncSummary}
          </p>
        )}
        {syncWarnings.length > 0 && (
          <ul aria-label="Sync warnings" className="flex list-disc flex-col gap-1 pl-5 text-meta text-warning">
            {syncWarnings.map((warning) => (
              <li key={warning} className="[overflow-wrap:anywhere]">
                {warning}
              </li>
            ))}
          </ul>
        )}
        {syncError && (
          <p role="alert" className="text-meta text-warning">
            {syncError}
          </p>
        )}
        {source === "git" && proposals && <ProposedChangesBanner proposals={proposals} />}
        {source === "git" && lastSyncedAt && (
          <p suppressHydrationWarning className="text-meta text-muted">
            Last synced {new Date(lastSyncedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.
          </p>
        )}
      </Card>
    </div>
  );
}
