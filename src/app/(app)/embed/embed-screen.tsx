"use client";

import Link from "next/link";
import { useState } from "react";

import { toast, toastResult } from "@/components/toast";
import { useTrackSave } from "@/components/save-tracker";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/select";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { copyText } from "@/lib/copy-text";
import { EMBED_FONTS, EMBED_PRESETS, EMBED_RADIUS, type EmbedAppearance, type EmbedFontId } from "@/lib/public-resume/embed-appearance";

import { saveEmbedAppearance } from "./embed-actions";
import { EmbedPreview, type PreviewSample } from "./embed-preview";

const PUBLIC_RESUME_SETTINGS = "/settings?section=public";
const sameAppearance = (a: EmbedAppearance, b: EmbedAppearance) => (Object.keys(a) as (keyof EmbedAppearance)[]).every((key) => a[key] === b[key]);
const HEX6 = /^#[0-9a-f]{6}$/i;
const HEX3 = /^#[0-9a-f]{3}$/i;
const expandHex = (hex: string) => (HEX3.test(hex) ? `#${[...hex.slice(1)].map((digit) => digit + digit).join("")}` : hex).toLowerCase();

/**
 * Embed (#21): the snippet that puts the widget on the Owner's own site, how it looks
 * there ("Match my site" or a Custom look) and a live preview of what's changed so far.
 */
export function EmbedScreen({ on, snippet, origins, initial }: { on: boolean; snippet: string; origins: string[]; initial: EmbedAppearance }) {
  const track = useTrackSave();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [sample, setSample] = useState<PreviewSample>("light");
  const dirty = !sameAppearance(draft, saved);
  const change = (changes: Partial<EmbedAppearance>) => setDraft((current) => ({ ...current, ...changes }));

  const copy = async () => toast((await copyText(snippet)) ? "Snippet copied." : "Couldn't copy it. Select the snippet and copy it instead.");

  const save = async () => {
    const result = toastResult(await track(saveEmbedAppearance(draft)));
    if (result.ok) {
      setSaved(result.data);
      setDraft(result.data);
    }
  };

  return (
    <div className="flex max-w-[1080px] flex-col gap-4 px-10 pb-[72px]">
      {!on && (
        <p role="status" className="rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
          The Public resume is off, so your site gets nothing from this snippet yet.{" "}
          <Link href={PUBLIC_RESUME_SETTINGS} className="font-medium underline">
            Turn it on in Settings → Public resume
          </Link>
          .
        </p>
      )}

      <Card className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <h2 className="text-control font-medium">Your snippet</h2>
          <p className="text-sm text-pretty text-muted">Paste this tag into any page (Astro, Hugo, Next, or plain HTML) to show the Latest resume button and tailoring form there.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <code className="min-w-0 flex-1 rounded-control border border-line-input bg-input px-3 py-2 font-mono text-[13px] [overflow-wrap:anywhere]">{snippet}</code>
          <Button variant="secondary" size="sm" onClick={() => void copy()}>
            Copy snippet
          </Button>
        </div>
        <div className="flex flex-col gap-1.5 text-meta text-muted">
          <p>
            Remember to add your site to{" "}
            <Link href={PUBLIC_RESUME_SETTINGS} className="font-medium text-ink underline">
              Allowed sites
            </Link>{" "}
            so browsers there can call the Public resume.
          </p>
          {origins.length > 0 ? (
            <ul aria-label="Allowed sites" className="flex flex-wrap gap-x-4 gap-y-1">
              {origins.map((origin) => (
                <li key={origin} className="font-mono text-[13px] [overflow-wrap:anywhere]">
                  {origin}
                </li>
              ))}
            </ul>
          ) : (
            <p>No sites are allowed yet, so a browser on your site would be refused.</p>
          )}
        </div>
      </Card>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
        <Card className="flex flex-col gap-5">
          <div className="flex flex-col gap-1.5">
            <h2 className="text-control font-medium">Appearance</h2>
            <p className="text-sm text-pretty text-muted">How the widget looks on your site. A --dossier-* variable your own CSS sets still wins over any of this.</p>
          </div>

          <SegmentedControl
            aria-label="Look"
            value={draft.mode}
            onValueChange={(mode) => change({ mode })}
            options={[
              { value: "match", label: "Match my site" },
              { value: "custom", label: "Custom" },
            ]}
          />

          {draft.mode === "match" ? (
            <p className="text-sm text-pretty text-muted">
              When your page loads the widget, it reads your page&apos;s font, text colour, background and accent (the colour of your links or main button) and uses them. Where it
              can&apos;t tell, it uses its own look. Try a light and a dark sample site in the preview.
            </p>
          ) : (
            <CustomControls draft={draft} change={change} />
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={!dirty} onClick={() => void save()}>
              Save appearance
            </Button>
            <Button variant="secondary" disabled={!dirty} onClick={() => setDraft(saved)}>
              Discard changes
            </Button>
          </div>
        </Card>

        <Card className="flex flex-col gap-4 lg:sticky lg:top-[88px]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-control font-medium">Preview</h2>
            <SegmentedControl
              size="sm"
              aria-label="Sample site"
              value={sample}
              onValueChange={setSample}
              options={[
                { value: "light", label: "Light site" },
                { value: "dark", label: "Dark site" },
              ]}
            />
          </div>
          <EmbedPreview appearance={draft} sample={sample} />
          <p className="text-meta text-muted">The preview shows what you&apos;ve changed, before you save. Nothing in it is sent anywhere.</p>
        </Card>
      </div>
    </div>
  );
}

function CustomControls({ draft, change }: { draft: EmbedAppearance; change: (changes: Partial<EmbedAppearance>) => void }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-label text-muted">Colours</span>
        {EMBED_PRESETS.map((preset) => (
          <Button key={preset.id} variant="secondary" size="sm" aria-label={`Start from ${preset.label}`} onClick={() => change(preset.colors)}>
            {preset.label}
          </Button>
        ))}
      </div>
      <ColorField label="Accent" value={draft.accent} onChange={(accent) => change({ accent })} />
      <ColorField label="Background" value={draft.background} onChange={(background) => change({ background })} />
      <ColorField label="Text" value={draft.text} onChange={(text) => change({ text })} />
      <Select label="Font" value={draft.font} onChange={(event) => change({ font: event.target.value as EmbedFontId })}>
        {(Object.keys(EMBED_FONTS) as EmbedFontId[]).map((id) => (
          <option key={id} value={id}>
            {EMBED_FONTS[id].label}
          </option>
        ))}
      </Select>
      <div className="flex flex-col gap-[7px]">
        <div className="flex items-baseline justify-between">
          <label htmlFor="embed-radius" className="text-label font-medium text-ink">
            Corner radius
          </label>
          <span className="text-meta text-muted tabular-nums">{draft.radius} px</span>
        </div>
        <input
          id="embed-radius"
          type="range"
          min={EMBED_RADIUS.min}
          max={EMBED_RADIUS.max}
          step={1}
          value={draft.radius}
          onChange={(event) => change({ radius: Number(event.target.value) })}
          className="w-full accent-[var(--color-primary)]"
        />
      </div>
    </div>
  );
}

/**
 * A colour picker and its hex code. The code takes a colour as soon as it's six digits, a shorthand
 * like #abc once the field is left, and goes back to the last good colour if it's left unfinished.
 */
function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const invalid = typed !== null && !HEX6.test(typed);
  return (
    <div className="flex flex-col gap-[7px]">
      <span className="text-label font-medium text-ink">{label}</span>
      <div className="flex items-center gap-3">
        <input
          type="color"
          aria-label={`${label} colour`}
          value={value}
          onChange={(event) => {
            setTyped(null);
            onChange(event.target.value);
          }}
          className="h-9 w-12 cursor-pointer rounded-control border border-line-input bg-input p-1"
        />
        <input
          type="text"
          aria-label={`${label} hex`}
          aria-invalid={invalid || undefined}
          value={typed ?? value}
          maxLength={7}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            const next = event.target.value.trim();
            setTyped(next);
            if (HEX6.test(next)) onChange(next.toLowerCase());
          }}
          onBlur={() => {
            if (typed !== null && HEX3.test(typed)) onChange(expandHex(typed));
            setTyped(null);
          }}
          className="w-28 rounded-control border border-line-input bg-input px-3 py-2 font-mono text-[13px] text-ink shadow-control focus:border-primary aria-invalid:border-error"
        />
      </div>
    </div>
  );
}
