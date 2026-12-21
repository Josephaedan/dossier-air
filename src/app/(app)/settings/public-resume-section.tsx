"use client";

import { useState } from "react";

import { useTrackSave } from "@/components/save-tracker";
import { toast, toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Toggle } from "@/components/ui/toggle";
import { copyText } from "@/lib/copy-text";
import { VISITOR_POSTING_NOTICE } from "@/lib/leads";
import { formatUsd } from "@/lib/public-resume/budget";
import { PUBLIC_FIELDS, type PublicFields } from "@/lib/public-resume/fields";

import { addPublicOrigin, removePublicOrigin, renderLatestResumeNow, savePublicResume } from "./public-resume-actions";
import { SettingsSectionIntro } from "./settings-screen";

export type PublicResumeView = {
  on: boolean;
  /** The Public profile, as an id: the first profile when none is chosen. */
  profileId: string;
  /** The Public profile was deleted: Visitors get nothing until another is chosen, and `profileId` is empty. */
  profileMissing: boolean;
  profiles: { id: string; name: string }[];
  fields: PublicFields;
  themeId: string;
  themes: { id: string; name: string }[];
  origins: string[];
  budgetUsd: number;
  /** This UTC month's Visitor spend against the budget. */
  spend: { spentUsd: number; resetsAt: string };
  /** When the Latest resume was last rendered, as an ISO time; null while there isn't one. */
  renderedAt: string | null;
};

const formatResetDate = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(iso));

function VisitorBudgetMeter({ budgetUsd, spend }: { budgetUsd: number; spend: { spentUsd: number; resetsAt: string } }) {
  const resetLabel = formatResetDate(spend.resetsAt);
  const paused = spend.spentUsd >= budgetUsd;
  const percent = budgetUsd > 0 ? Math.min(100, Math.round((spend.spentUsd / budgetUsd) * 100)) : 100;
  return (
    <div className="flex max-w-md flex-col gap-2">
      <p className="text-meta text-muted">
        {formatUsd(spend.spentUsd)} of {formatUsd(budgetUsd)} spent this month · resets {resetLabel}
      </p>
      <div
        role="progressbar"
        aria-label="Monthly Visitor budget used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-1.5 w-full overflow-hidden rounded-full bg-track"
      >
        <div
          className={`h-full rounded-full transition-[width] ${paused ? "bg-warning" : "bg-primary"}`}
          style={{ width: `${percent}%` }}
        />
      </div>
      {paused && (
        <p role="note" className="rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
          Paused until {resetLabel}. Visitors can still download the Latest resume until the budget resets or you raise it.
        </p>
      )}
    </div>
  );
}

/**
 * Settings → Public resume (#15, ADR-0009): lets Visitors get the Latest
 * resume from the Owner's own site, off until it's turned on here. Then the
 * Owner chooses the Public profile, which contact details are Public fields
 * (phone and street address are hidden until ticked), the Visitor theme, the
 * sites allowed to call it from a browser, and the monthly Visitor budget.
 */
export function PublicResumeSection({
  initial,
  address,
  embedSnippet,
}: {
  initial: PublicResumeView;
  address: string;
  embedSnippet: string;
}) {
  const track = useTrackSave();
  const [view, setView] = useState(initial);
  const [draft, setDraft] = useState("");
  const [budget, setBudget] = useState(String(initial.budgetUsd));

  /** Saves a change, showing it at once; it goes back to what it was when the save fails. */
  const save = async (change: Parameters<typeof savePublicResume>[0], show: Partial<PublicResumeView>) => {
    const before = view;
    setView({ ...view, ...show });
    const result = toastResult(await track(savePublicResume(change)));
    if (!result.ok) {
      setView((current) => ({ ...current, ...Object.fromEntries(Object.keys(show).map((key) => [key, before[key as keyof PublicResumeView]])) }));
      if (change.budgetUsd !== undefined) setBudget(String(before.budgetUsd));
      return;
    }
    setView((current) => ({ ...current, renderedAt: result.data.renderedAt, budgetUsd: result.data.budgetUsd, spend: result.data.spend }));
    if (change.budgetUsd !== undefined) setBudget(String(result.data.budgetUsd));
  };

  const saveBudget = () => {
    const budgetUsd = Number(budget);
    if (budget.trim() === "" || !Number.isFinite(budgetUsd) || budgetUsd === view.budgetUsd) return setBudget(String(view.budgetUsd));
    void save({ budgetUsd }, { budgetUsd });
  };

  const addOrigin = async () => {
    const result = toastResult(await track(addPublicOrigin({ origin: draft })));
    if (!result.ok) return;
    setView({ ...view, origins: result.data.origins });
    setDraft("");
  };

  const removeOrigin = async (origin: string) => {
    const result = toastResult(await track(removePublicOrigin({ origin })));
    if (result.ok) setView({ ...view, origins: result.data.origins });
  };

  const renderAgain = async () => {
    const result = toastResult(await track(renderLatestResumeNow({})));
    if (result.ok) setView({ ...view, renderedAt: result.data.renderedAt, budgetUsd: result.data.budgetUsd, spend: result.data.spend });
  };

  const copy = async () => toast((await copyText(address)) ? "Address copied." : "Couldn't copy it. Select the address and copy it instead.");

  const copyEmbed = async () => toast((await copyText(embedSnippet)) ? "Snippet copied." : "Couldn't copy it. Select the snippet and copy it instead.");

  return (
    <>
      <SettingsSectionIntro title="Public resume">
        Let Visitors to your own site download your latest resume. Nothing is public until you turn it on, and then only what you choose here.
      </SettingsSectionIntro>

      <Card padding="none" className="px-7 py-4">
        <Toggle
          label="Let Visitors get your resume"
          description={
            view.on
              ? "On. Visitors can download the Latest resume at the address below."
              : "Off. The public addresses answer as if they didn't exist on this server."
          }
          checked={view.on}
          onCheckedChange={(on) => void save({ on }, { on })}
        />
      </Card>

      {view.on && (
        <>
          <Card className="flex flex-col gap-5">
            {view.profileMissing && (
              <p role="note" className="rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
                The profile you chose was deleted. Visitors get nothing until you choose another.
              </p>
            )}
            <Select
              label="Public profile"
              hint="The one profile Visitors' resumes are made from. Your other profiles stay private."
              value={view.profileId}
              onChange={(event) => event.target.value && void save({ profileId: event.target.value }, { profileId: event.target.value, profileMissing: false })}
            >
              {view.profileMissing && <option value="">Choose a profile…</option>}
              {view.profiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
            </Select>

            <fieldset className="flex flex-col gap-3">
              <legend className="mb-1 text-label text-muted">Public fields</legend>
              <p className="text-meta text-muted">The contact details that go on Visitors&apos; resumes. Your phone number and street address stay hidden unless you tick them.</p>
              {PUBLIC_FIELDS.map(({ key, label }) => (
                <Checkbox
                  key={key}
                  label={label}
                  checked={view.fields[key]}
                  onChange={(event) => {
                    const fields = { ...view.fields, [key]: event.target.checked };
                    void save({ fields }, { fields });
                  }}
                />
              ))}
            </fieldset>

            <Select
              label="Visitor theme"
              hint="Every Visitor's resume looks like this, whatever your own resumes use."
              value={view.themeId}
              onChange={(event) => void save({ themeId: event.target.value }, { themeId: event.target.value })}
            >
              {view.themes.map((theme) => (
                <option key={theme.id} value={theme.id}>
                  {theme.name}
                </option>
              ))}
            </Select>
          </Card>

          <Card className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <h3 className="text-control font-medium">Allowed sites</h3>
              <p className="text-sm text-pretty text-muted">
                Only pages on these sites can call the public addresses from a browser. Give each as its address, such as https://me.example. A link that opens the
                PDF needs no site here.
              </p>
            </div>
            {view.origins.length > 0 && (
              <ul aria-label="Allowed sites" className="flex flex-col gap-2">
                {view.origins.map((origin) => (
                  <li key={origin} className="flex flex-wrap items-center gap-3">
                    <code className="min-w-0 flex-1 font-mono text-[13px] [overflow-wrap:anywhere]">{origin}</code>
                    <Button variant="text" size="sm" onClick={() => void removeOrigin(origin)}>
                      Remove <span className="sr-only">{origin}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap items-end gap-3">
              <Input
                label="Site address"
                className="min-w-0 flex-1"
                inputClassName="font-mono text-[13.5px]"
                placeholder="https://me.example"
                spellCheck={false}
                autoComplete="off"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void addOrigin();
                  }
                }}
              />
              <Button variant="secondary" onClick={() => void addOrigin()}>
                Add
              </Button>
            </div>
          </Card>

          <Card className="flex flex-col gap-4">
            <Input
              label="Monthly Visitor budget (US dollars)"
              hint="What Visitors' AI use may cost you each month. The Latest resume costs nothing per download."
              type="number"
              min={0}
              max={1000}
              step="0.5"
              className="max-w-xs"
              value={budget}
              onChange={(event) => setBudget(event.target.value)}
              onBlur={saveBudget}
            />
            <VisitorBudgetMeter budgetUsd={view.budgetUsd} spend={view.spend} />
          </Card>

          <Card className="flex flex-col gap-3">
            <div className="flex flex-col gap-[7px]">
              <span className="text-label text-muted">Latest resume address</span>
              <div className="flex flex-wrap items-center gap-3">
                <code className="min-w-0 flex-1 rounded-control border border-line-input bg-input px-3 py-2 font-mono text-[13px] [overflow-wrap:anywhere]">{address}</code>
                <Button variant="secondary" size="sm" onClick={() => void copy()}>
                  Copy
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-meta text-muted">
              <span suppressHydrationWarning>
                {view.renderedAt ? `Rendered ${new Date(view.renderedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.` : "Not rendered yet."}
              </span>
              <Button variant="secondary" size="sm" onClick={() => void renderAgain()}>
                Render again
              </Button>
            </div>
            <p className="text-meta text-muted">
              It&apos;s rendered when you turn this on, when you change the Public profile, the Public fields or the Visitor theme, and a few seconds after you edit the profile
              itself. Render again only if it looks out of date.
            </p>
            <p className="text-meta text-muted">
              When Visitors tailor your resume, the embed tells them: &ldquo;{VISITOR_POSTING_NOTICE}&rdquo;
            </p>
          </Card>

          <Card className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <h3 className="text-control font-medium">Embed on your site</h3>
              <p className="text-sm text-pretty text-muted">
                Paste this tag into any page (Astro, Hugo, Next, or plain HTML) to show the Latest resume button and tailoring form there.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <code className="min-w-0 flex-1 rounded-control border border-line-input bg-input px-3 py-2 font-mono text-[13px] [overflow-wrap:anywhere]">{embedSnippet}</code>
              <Button variant="secondary" size="sm" onClick={() => void copyEmbed()}>
                Copy snippet
              </Button>
            </div>
            <p className="text-meta text-muted">
              Remember to add your site to <strong>Allowed sites</strong> above so browsers there can call the Public resume.
            </p>
          </Card>
        </>
      )}
    </>
  );
}
