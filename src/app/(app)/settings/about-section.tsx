import Link from "next/link";

import { buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { REPOSITORY_URL, UPSTREAM_URL } from "@/lib/repository";

import { SettingsSectionIntro } from "./settings-screen";

const LINK = "underline underline-offset-2";

export type AboutFacts = { label: string; value: string }[];

/** Settings → About: facts about this install, and the setup guide. Nothing here reaches out to anyone. */
export function AboutSection({ facts }: { facts: AboutFacts }) {
  return (
    <>
      <SettingsSectionIntro title="About this install">Free and open source. No accounts, no subscriptions.</SettingsSectionIntro>
      <p className="text-sm text-pretty text-muted">
        Dossier Air is a fork of{" "}
        <a href={UPSTREAM_URL} target="_blank" rel="noreferrer" className={LINK}>
          Dossier
        </a>{" "}
        by AienTech, under the{" "}
        <a href={`${REPOSITORY_URL}/blob/main/LICENSE`} target="_blank" rel="noreferrer" className={LINK}>
          AGPL-3.0 licence
        </a>
        .{" "}
        <a href={REPOSITORY_URL} target="_blank" rel="noreferrer" className={LINK}>
          Source code
        </a>
        .
      </p>
      <Card padding="none" className="px-7 py-2">
        <dl>
          {facts.map(({ label, value }) => (
            <div key={label} className="flex justify-between gap-4 border-t border-line py-3.5 text-sm first:border-t-0">
              <dt className="text-muted">{label}</dt>
              <dd className="text-right font-mono text-[13px] [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <Card padding="none" className="flex flex-wrap items-center justify-between gap-3 px-7 py-4">
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">Setup guide</span>
          <span className="text-meta text-muted">Walks through the AI, job search, scoring, Gmail and Calendar, and your profile, one step at a time.</span>
        </div>
        <Link href="/welcome?step=start" className={buttonClassName("secondary", "sm")}>
          Open the setup guide
        </Link>
      </Card>
    </>
  );
}
