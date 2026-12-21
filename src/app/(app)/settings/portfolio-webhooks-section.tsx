"use client";

import { useState } from "react";

import { useTrackSave } from "@/components/save-tracker";
import { toast, toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { copyText } from "@/lib/copy-text";
import type { PortfolioWebhookView } from "@/lib/public-resume/webhooks";

import { createPortfolioWebhook, deletePortfolioWebhook } from "./portfolio-webhooks-actions";
import { SettingsSectionIntro } from "./settings-screen";

function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Settings → Public resume → Profile changed webhooks (#28): lets the Owner
 * list deploy-hook URLs that Dossier Air calls whenever the Public profile
 * changes, with rapid edits folded together and each POST signed with an
 * HMAC-SHA256 secret shown once when the webhook is added.
 */
export function PortfolioWebhooksSection({ initial }: { initial: PortfolioWebhookView[] }) {
  const track = useTrackSave();
  const [webhooks, setWebhooks] = useState(initial);
  const [draftUrl, setDraftUrl] = useState("");
  const [revealedSecret, setRevealedSecret] = useState<{ id: string; url: string; secret: string } | null>(null);

  const addWebhook = async () => {
    const result = toastResult(await track(createPortfolioWebhook({ url: draftUrl })));
    if (!result.ok) return;
    setWebhooks((current) => [...current, result.data.webhook]);
    setRevealedSecret({ id: result.data.webhook.id, url: result.data.webhook.url, secret: result.data.secret });
    setDraftUrl("");
  };

  const removeWebhook = async (id: string) => {
    const result = toastResult(await track(deletePortfolioWebhook({ id })));
    if (!result.ok) return;
    setWebhooks((current) => current.filter((w) => w.id !== id));
    if (revealedSecret?.id === id) setRevealedSecret(null);
  };

  const copySecret = async () => {
    if (!revealedSecret) return;
    toast(
      (await copyText(revealedSecret.secret))
        ? "Signing secret copied."
        : "Couldn't copy it. Select the secret and copy it instead.",
    );
  };

  return (
    <div className="mt-6 flex flex-col gap-5">
      <SettingsSectionIntro title="Profile changed webhooks">
        Add URLs such as Vercel, Netlify, or Cloudflare Pages deploy hooks. Dossier Air sends a signed POST whenever your
        Public profile changes, folding rapid edits together.
      </SettingsSectionIntro>

      <Card className="flex flex-col gap-5">
        {revealedSecret && (
          <div role="status" className="flex flex-col gap-3 rounded-card border border-line bg-surface px-4 py-3">
            <p className="text-meta text-ink">
              Signing secret for <code className="font-mono text-[13px] [overflow-wrap:anywhere]">{revealedSecret.url}</code>.
              It&apos;s shown only once — save it if your receiver verifies{" "}
              <code className="font-mono text-[13px]">X-Dossier-Signature</code>.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <code className="min-w-0 flex-1 rounded-control border border-line-input bg-input px-3 py-2 font-mono text-[13px] [overflow-wrap:anywhere]">
                {revealedSecret.secret}
              </code>
              <Button variant="secondary" size="sm" onClick={() => void copySecret()}>
                Copy secret
              </Button>
              <Button variant="text" size="sm" onClick={() => setRevealedSecret(null)}>
                Done
              </Button>
            </div>
          </div>
        )}

        {webhooks.length === 0 ? (
          <p className="text-meta text-muted">No webhooks configured yet.</p>
        ) : (
          <ul aria-label="Profile changed webhooks" className="flex flex-col divide-y divide-line">
            {webhooks.map((webhook) => (
              <li key={webhook.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <code className="font-mono text-[13px] text-ink [overflow-wrap:anywhere]">{webhook.url}</code>
                  {webhook.lastError ? (
                    <div className="flex flex-col gap-0.5">
                      <p role="alert" className="text-meta text-warning" suppressHydrationWarning>
                        {webhook.lastError}{" "}
                        {webhook.lastAttemptAt ? `Last attempt ${formatTimestamp(webhook.lastAttemptAt)}. ` : ""}
                        Retries on the next change.
                      </p>
                      {webhook.lastSuccessAt && (
                        <p className="text-meta text-muted" suppressHydrationWarning>
                          Last delivered {formatTimestamp(webhook.lastSuccessAt)}.
                        </p>
                      )}
                    </div>
                  ) : webhook.lastAttemptAt ? (
                    <p className="text-meta text-muted" suppressHydrationWarning>
                      Delivered {formatTimestamp(webhook.lastAttemptAt)}
                      {webhook.lastStatus !== null ? ` (${webhook.lastStatus})` : ""}.
                    </p>
                  ) : (
                    <p className="text-meta text-muted">Never sent.</p>
                  )}
                </div>
                <Button variant="text" size="sm" onClick={() => void removeWebhook(webhook.id)}>
                  Remove <span className="sr-only">{webhook.url}</span>
                </Button>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-end gap-3 border-t border-line pt-4">
          <Input
            label="Webhook URL"
            className="min-w-0 flex-1"
            inputClassName="font-mono text-[13.5px]"
            placeholder="https://api.vercel.com/v1/integrations/deploy/..."
            spellCheck={false}
            autoComplete="off"
            value={draftUrl}
            onChange={(event) => setDraftUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void addWebhook();
              }
            }}
          />
          <Button variant="secondary" onClick={() => void addWebhook()}>
            Add webhook
          </Button>
        </div>
      </Card>
    </div>
  );
}
