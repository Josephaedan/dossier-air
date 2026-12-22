"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { PageHeader } from "@/components/page-header";
import { toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates";
import { LEAD_RETENTION_DAYS } from "@/lib/leads";
import type { LeadRow } from "@/lib/leads-data";

import { markAllLeadsSeen, removeLead, turnLeadIntoApplication } from "./actions";

/**
 * Leads list (#20, ADR-0010): shows each Tailored resume request with no
 * Visitor data, lets the Owner turn a Lead into a Draft Application in one
 * step (reusing the posting already read) or delete it. Marks unseen Leads as
 * seen on arrival while keeping the initial "New" badge visible for this visit.
 */
export function LeadsScreen({ leads: initialLeads, timeZone }: { leads: LeadRow[]; timeZone?: string }) {
  const router = useRouter();
  const [removedIds, setRemovedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [convertedIds, setConvertedIds] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [unseenIds] = useState(() => new Set(initialLeads.filter((lead) => lead.seenAt === null).map((lead) => lead.id)));
  const [busyWith, setBusyWith] = useState<{ id: string; doing: "convert" | "remove" } | null>(null);
  const markedRef = useRef(false);

  const leads = initialLeads
    .filter((lead) => !removedIds.has(lead.id))
    .map((lead) => {
      const convertedId = convertedIds.get(lead.id);
      return convertedId && !lead.applicationId ? { ...lead, applicationId: convertedId } : lead;
    });

  useEffect(() => {
    if (markedRef.current || unseenIds.size === 0) return;
    markedRef.current = true;
    void markAllLeadsSeen({ ids: [...unseenIds] }).then((result) => {
      if (result.ok) router.refresh();
    });
  }, [router, unseenIds]);

  const convert = async (id: string) => {
    setBusyWith({ id, doing: "convert" });
    try {
      const result = toastResult(await turnLeadIntoApplication({ id }));
      if (!result.ok) return;
      setConvertedIds((current) => new Map(current).set(id, result.data.applicationId));
      router.push(`/applications/${result.data.applicationId}`);
    } finally {
      setBusyWith(null);
    }
  };

  const remove = async (id: string) => {
    setBusyWith({ id, doing: "remove" });
    try {
      const result = toastResult(await removeLead({ id }));
      if (!result.ok) return;
      setRemovedIds((current) => new Set(current).add(id));
      router.refresh();
    } finally {
      setBusyWith(null);
    }
  };

  return (
    <>
      <PageHeader
        title="Leads"
        description={`Job postings Visitors tailored your resume for. No IP address, name or email is stored. Leads are deleted after ${LEAD_RETENTION_DAYS} days.`}
      />

      <div className="flex max-w-[860px] flex-col gap-4 px-10 pb-[72px]">
        {leads.length === 0 ? (
          <Card className="py-8">
            <p className="text-sm text-muted">
              No leads yet. When a Visitor tailors your Public resume to a job posting, it will appear here.
            </p>
          </Card>
        ) : (
          <ul aria-label="Leads" className="flex flex-col gap-4">
            {leads.map((lead) => {
              const isNew = unseenIds.has(lead.id);
              const details = [lead.location, lead.mode, lead.salary].filter(Boolean).join(" · ");
              const doing = busyWith?.id === lead.id ? busyWith.doing : null;

              return (
                <li key={lead.id}>
                  <Card className="flex flex-col gap-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-[15px] font-medium text-ink">{lead.company || "Unknown company"}</h2>
                          {isNew && (
                            <span className="inline-flex items-center rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold text-on-primary">
                              New
                            </span>
                          )}
                          {lead.requests > 1 && (
                            <span className="inline-flex items-center rounded-full border border-line-card bg-hover px-2 py-0.5 text-[11px] font-medium text-muted tabular-nums">
                              {lead.requests} requests
                            </span>
                          )}
                          {lead.matchSummary && (
                            <span className="inline-flex items-center rounded-full border border-line-card px-2 py-0.5 text-[11px] font-medium text-ink tabular-nums">
                              {lead.matchSummary.band} · {lead.matchSummary.hit}/{lead.matchSummary.total}
                            </span>
                          )}
                        </div>
                        {(lead.role || lead.title) && (
                          <p className="text-sm text-ink">{lead.role || lead.title}</p>
                        )}
                        <p className="text-meta text-muted">
                          <span suppressHydrationWarning>{formatDateTime(lead.updatedAt, timeZone)}</span>
                          {details ? ` · ${details}` : ""}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {lead.applicationId ? (
                          <Link href={`/applications/${lead.applicationId}`} className={buttonClassName("secondary", "sm")}>
                            Open application
                          </Link>
                        ) : (
                          <Button variant="primary" size="sm" busy={doing === "convert"} disabled={doing !== null} onClick={() => void convert(lead.id)}>
                            {doing === "convert" ? "Turning it into an application…" : "Turn into application"}
                          </Button>
                        )}
                        <Button variant="text" size="sm" busy={doing === "remove"} disabled={doing !== null} onClick={() => void remove(lead.id)}>
                          {doing === "remove" ? "Deleting…" : "Delete"}
                        </Button>
                      </div>
                    </div>

                    {lead.postingText && (
                      <details className="rounded-control border border-line-card bg-surface px-3.5 py-2.5">
                        <summary className="cursor-pointer text-meta font-medium text-muted hover:text-ink">
                          View posting
                        </summary>
                        <pre className="mt-2.5 max-h-72 overflow-auto font-sans text-sm leading-relaxed whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">
                          {lead.postingText}
                        </pre>
                      </details>
                    )}
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}
