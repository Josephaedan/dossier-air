"use client";

import { createContext, useContext, useState } from "react";

import { toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import type { ProposalView } from "@/lib/content-source/proposals";

import { sendProposedChanges } from "../settings/content-source-actions";

// Proposed changes (#24): in Git mode, what the Owner has changed in the Public profile that the
// Portfolio content doesn't have yet. Entries carry a mark and the top of the editor says where
// they've gone.

/** How an entry differs from the content, by the entry's id; empty unless this is the Public profile in Git mode. */
const MarksContext = createContext<Record<string, "ADDED" | "EDITED" | "DELETED">>({});

export const ProposedChangesProvider = MarksContext;

/** How each entry differs from the Portfolio content, by id. */
export const useProposedMarks = () => useContext(MarksContext);

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * The editor's note about Proposed changes: how many, a link to the pull request they went in, and why
 * GitHub couldn't be reached when it couldn't, with a button to try again. Shows nothing without any.
 */
export function ProposedChangesBanner({ proposals }: { proposals: ProposalView }) {
  const [sending, setSending] = useState(false);
  const { added, edited, deleted } = proposals.counts;
  const total = added + edited + deleted;
  if (total === 0 && !proposals.pullRequest && !proposals.error) return null;

  const parts = [edited > 0 && `${edited} edited`, added > 0 && `${added} added`, deleted > 0 && `${deleted} removed`].filter(Boolean);
  const sendAgain = async () => {
    setSending(true);
    try {
      toastResult(await sendProposedChanges({}));
    } finally {
      setSending(false);
    }
  };

  return (
    <section aria-label="Proposed changes" className="flex flex-col gap-1.5 rounded-card border border-line-card bg-card px-5 py-4 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="font-medium">{plural(total, "Proposed change")}</h2>
        {proposals.pullRequest ? (
          <a href={proposals.pullRequest.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
            Pull request #{proposals.pullRequest.number} ↗
          </a>
        ) : (
          !proposals.error && <span className="text-muted">Sending to GitHub…</span>
        )}
      </div>
      {parts.length > 0 && <p className="text-meta text-muted">{parts.join(" · ")}</p>}
      <p className="text-meta text-pretty text-muted">
        They already count in your resumes. Merge the pull request to keep them in your Portfolio content; close it without merging and the next sync turns them down.
      </p>
      {proposals.error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 text-meta text-warning">
          <span>{proposals.error}</span>
          <Button variant="secondary" size="sm" disabled={sending} onClick={() => void sendAgain()}>
            Try again
          </Button>
        </div>
      )}
    </section>
  );
}
