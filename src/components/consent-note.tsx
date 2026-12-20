"use client";

import { useState } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/cn";

/**
 * A portal's consent note (#223), in Settings → Job search and the setup guide:
 * a portal with one is searched only once "I understand" is ticked. After
 * that the note stays, without the box.
 */
export function ConsentNote({ note, accepted, onAccept, className }: { note: string; accepted: boolean; onAccept: () => Promise<boolean>; className?: string }) {
  const [saving, setSaving] = useState(false);
  const accept = async () => {
    setSaving(true);
    // Stays ticked once saved; the page then shows the note without the box.
    if (!(await onAccept())) setSaving(false);
  };
  return (
    <div role="note" className={cn("flex flex-col gap-3 rounded-card bg-warning-surface px-4 py-3 text-meta text-warning", className)}>
      <p>{note}</p>
      {!accepted && (
        <Checkbox
          label={<span className="font-medium text-ink">I understand, and choose this source myself</span>}
          checked={saving}
          disabled={saving}
          onChange={(event) => {
            if (event.target.checked) void accept();
          }}
        />
      )}
    </div>
  );
}
