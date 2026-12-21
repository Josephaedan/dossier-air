import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { env } from "@/lib/env";
import { EMBED_SCRIPT_PATH } from "@/lib/public-resume/embed-script";
import { requestOrigin } from "@/lib/settings-views";
import { loadSettings } from "@/lib/settings-data";

import { EmbedScreen } from "./embed-screen";

export const metadata: Metadata = { title: "Embed" };

/** Embed (#21): the snippet for the Owner's own site, how the widget looks there, and a preview. */
export default async function EmbedPage() {
  const [settings, origin] = await Promise.all([loadSettings(), env.DOSSIER_PUBLIC_URL ? Promise.resolve(env.DOSSIER_PUBLIC_URL) : requestOrigin()]);
  const base = origin.replace(/\/+$/, "");
  return (
    <>
      <PageHeader
        title="Embed"
        description="Put your Latest resume and the tailoring form on your own site with one line of HTML, and make it look like it belongs there."
      />
      <EmbedScreen
        on={settings.publicResume}
        snippet={`<script src="${base}${EMBED_SCRIPT_PATH}" async></script>`}
        origins={settings.publicOrigins}
        initial={settings.embedAppearance}
      />
    </>
  );
}
