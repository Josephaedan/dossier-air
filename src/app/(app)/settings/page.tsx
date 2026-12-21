import type { Metadata } from "next";
import { headers } from "next/headers";

import { loadAiConfig, loadAiSettingsView, loadAiSettingsViewFor } from "@/lib/ai/config";
import { agentPortal, jobSearchView, loadJobSearchConfig } from "@/lib/job-search/config";
import { portalUpdates } from "@/lib/portals/updates";
import { COUNTRIES } from "@/lib/job-search/countries";
import { loadSearch } from "@/lib/posting-searches";
import { agentPortals } from "@/lib/agent/run";
import { listAgentSearches } from "@/lib/agent/searches";
import { promptCatalog } from "@/lib/ai/prompt-catalog";
import { providerOption } from "@/lib/ai/provider-options";
import { lastNightlyBackup } from "@/lib/backup-schedule";
import { listBackups } from "@/lib/backups";
import { mcpUrl } from "@/lib/connector/oauth";
import { listPersonalTokens } from "@/lib/connector/personal-tokens";
import { exportFileName } from "@/lib/data-export";
import { env } from "@/lib/env";
import { redirectUri } from "@/lib/google/oauth";
import { googleClientView, googleView, requestOrigin, whenRan } from "@/lib/settings-views";
import { lastKnownTimeZone, userTimeZone } from "@/lib/time-zone";
import { appVersion } from "@/lib/version";
import { prisma } from "@/lib/prisma";
import { loadProfileName } from "@/lib/profile-data";
import { scoringProblem } from "@/lib/scoring";
import { loadScoringConfig, scoringView } from "@/lib/scoring/config";
import { agentCoversOf } from "@/lib/settings";
import { loadSettings } from "@/lib/settings-data";
import { loadSettingsStatus } from "@/lib/settings-status-data";

import { AgentSection } from "./agent-section";
import { PortalCatalog } from "./browse-portals";
import { AiBehaviour } from "./ai-behaviour";
import { AiDataFlows } from "./ai-data-flows";
import { AiProviderSection, ScoringProviderSwitch } from "./ai-provider-section";
import { DataSection } from "./data-section";
import { DocumentsSection } from "./documents-section";
import { PromptsSection } from "./prompts-section";
import { GoogleSection } from "./google-section";
import { GoogleNotice } from "./google-notice";
import { JobSearchSection } from "./job-search-section";
import { ScoringSection } from "./scoring-section";
import { AboutSection, type AboutFacts } from "./about-section";
import { ConnectorSection } from "./connector-section";
import { PublicResumeSection } from "./public-resume-section";
import { ContentSourceSection } from "./content-source-section";
import { PortfolioWebhooksSection } from "./portfolio-webhooks-section";
import { NotificationsSection } from "./notifications-section";
import { CONTENT_SOURCE_TOKEN, secretState } from "@/lib/secrets";
import { settingsSectionFromParam } from "./sections";
import { SettingsOverview } from "./settings-overview";
import { SettingsScreen } from "./settings-screen";
import { loadVisitorBudgetStatus } from "@/lib/public-resume/budget-data";
import { EMBED_SCRIPT_PATH } from "@/lib/public-resume/embed-script";
import { publicProfileId } from "@/lib/public-resume/profile";
import { listPortfolioWebhooks } from "@/lib/public-resume/webhooks";
import { listProfiles, profileSearchDefaults } from "@/lib/profiles";
import { loadThemes } from "@/lib/theme-data";
import { listChannels, listDeliveries } from "@/lib/notifications/store";

export const metadata: Metadata = { title: "Settings" };

/** Settings (PRD §6.8); the section is in `?section=` (E10-1), and without one the overview (E34-2). */
export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const params = await searchParams;
  const section = settingsSectionFromParam(params.section);
  const [settings, status, aiView, scoringAiView] = await Promise.all([
    loadSettings(),
    loadSettingsStatus(),
    section === "ai" ? loadAiSettingsView() : null,
    section === "ai" || section === "scoring" ? loadAiSettingsViewFor("scoring") : null,
  ]);

  return (
    <SettingsScreen
      section={section}
      status={status}
      aside={aiView ? <AiDataFlows initial={{ provider: aiView.provider, baseUrl: aiView.baseUrl }} /> : section === "jobs" ? <PortalCatalog /> : undefined}
    >
      {section === "overview" ? (
        <SettingsOverview status={status} />
      ) : aiView ? (
        <>
          <AiProviderSection initial={aiView} />
          <ScoringProviderSwitch initial={scoringAiView} />
          <AiBehaviour initial={{ creativity: settings.creativity, strict: settings.strict, showDiff: settings.showDiff, dailyNoteAi: settings.dailyNoteAi }} />
        </>
      ) : section === "jobs" ? (
        <JobSearchSection initial={await jobSearchViewWithUpdates()} archiveDays={settings.archiveAfterDays} excludedEmployers={settings.excludedEmployers} />
      ) : section === "scoring" ? (
        <ScoringSection initial={scoringView(await loadScoringConfig())} scoringModel={scoringAiView?.model ?? null} />
      ) : section === "agent" ? (
        <AgentSection
          initial={{
            enabled: settings.agentEnabled,
            hour: settings.agentHour,
            covers: agentCoversOf(settings),
            maxScores: settings.agentMaxScores,
            maxDrafts: settings.agentMaxDrafts,
            autoDraft: settings.agentAutoDraft,
          }}
          searches={await listAgentSearches()}
          suggestedQuery={(await loadSearch())?.query}
          profiles={await Promise.all((await listProfiles()).map(async (profile) => ({ ...profile, defaults: await profileSearchDefaults(profile.id) })))}
          source={agentPortal(await loadJobSearchConfig())}
          sources={agentPortals(await loadJobSearchConfig())}
          scoring={await scoringReadiness()}
          countries={COUNTRIES}
          timeZone={await lastKnownTimeZone()}
        />
      ) : section === "notifications" ? (
        <NotificationsSection initial={{ channels: await listChannels(), log: await listDeliveries() }} />
      ) : section === "google" ? (
        <>
          <GoogleNotice outcome={typeof params.google === "string" ? params.google : null} />
          <GoogleSection
            connection={await googleView()}
            client={await googleClientView()}
            browserTimeZone={(await userTimeZone()) ?? null}
            redirectUri={redirectUri(await requestOrigin())}
            initial={{
              gmailRead: settings.gmailRead,
              gmailScope: settings.gmailScope,
              gmailInterval: settings.gmailInterval,
              calendarAvailability: settings.calendarAvailability,
              calendarEvents: settings.calendarEvents,
              calendarId: settings.calendarId,
              workDays: settings.workDays,
              workStart: settings.workStart,
              workEnd: settings.workEnd,
              workTimeZone: settings.workTimeZone,
              slotMinutes: settings.slotMinutes,
              bufferMinutes: settings.bufferMinutes,
            }}
          />
        </>
      ) : section === "connector" ? (
        <ConnectorSection
          initial={{ on: settings.connectorEnabledAt !== null, redirects: settings.connectorRedirects, tokens: await listPersonalTokens() }}
          address={mcpUrl(env.DOSSIER_PUBLIC_URL ?? (await requestOrigin()))}
        />
      ) : section === "public" ? (
        <>
          <PublicResumeSection
            initial={{
              on: settings.publicResume,
              profileId: (await publicProfileId(settings)) ?? "",
              profileMissing: (await publicProfileId(settings)) === null,
              profiles: await listProfiles(),
              fields: settings.publicFields,
              themeId: settings.visitorThemeId,
              themes: (await loadThemes()).map(({ id, name }) => ({ id, name })),
              origins: settings.publicOrigins,
              budgetUsd: settings.visitorBudgetUsd,
              spend: await visitorSpend(settings.visitorBudgetUsd),
              renderedAt: settings.latestResumeRenderedAt,
            }}
            address={`${(env.DOSSIER_PUBLIC_URL ?? (await requestOrigin())).replace(/\/+$/, "")}/api/public/resume`}
            embedSnippet={`<script src="${(env.DOSSIER_PUBLIC_URL ?? (await requestOrigin())).replace(/\/+$/, "")}${EMBED_SCRIPT_PATH}" async></script>`}
          />
          <ContentSourceSection
            initial={{
              source: settings.contentSource,
              repo: settings.contentSourceRepo ?? "",
              branch: settings.contentSourceBranch ?? "main",
              contentPath: settings.contentSourcePath ?? "content",
              tokenState: secretState(CONTENT_SOURCE_TOKEN, settings.contentSourceTokenEnc),
              lastSyncedAt: settings.contentSourceLastSyncedAt,
            }}
          />
          <PortfolioWebhooksSection initial={await listPortfolioWebhooks()} />
        </>
      ) : section === "data" ? (
        <DataSection
          hasApiKey={[settings.apiKeyEnc, settings.jsearchKeyEnc, settings.adzunaKeyEnc].some((key) => key !== null) || Object.keys(settings.portalKeysEnc).length > 0}
          exportName={exportFileName()}
          backups={{
            on: settings.nightlyBackup,
            retentionDays: env.DOSSIER_BACKUP_RETENTION_DAYS,
            where: "private Blob storage",
            lastRun: whenRan(await lastNightlyBackup()),
            problem: settings.backupProblem,
          }}
          backupFiles={(await listBackups()).map(({ name, modified }) => ({ name, modified: modified.toISOString() }))}
          jobRetentionHours={settings.jobRetentionHours}
          timeZone={await lastKnownTimeZone()}
          ownerTimeZone={settings.timeZone}
        />
      ) : section === "prompts" ? (
        // The fixed parts as they are with today's settings: "Never invent experience", and the language.
        <PromptsSection prompts={promptCatalog(settings.guidance, { strict: settings.strict, language: settings.docLanguage })} />
      ) : section === "documents" ? (
        <DocumentsSection
          // Only these fields: the settings also hold the encrypted API key, which never leaves the server.
          initial={{
            paper: settings.paper,
            dateFormat: settings.dateFormat,
            defaultTone: settings.defaultTone,
            docLanguage: settings.docLanguage,
            customLanguages: settings.customLanguages,
            fileNamePattern: settings.fileNamePattern,
            includeRefs: settings.includeRefs,
            entrySkills: settings.entrySkills,
            documentsToWrite: settings.documentsToWrite,
          }}
          preview={await filePreview()}
        />
      ) : (
        <AboutSection facts={await aboutFacts()} />
      )}
    </SettingsScreen>
  );
}

/** What scores the job agent's postings, and whether it's set up (#274). */
async function scoringReadiness() {
  const config = await loadScoringConfig();
  return { scorer: config.scorer, ready: (await scoringProblem(config)) === null };
}




/** The file name preview uses your name and your latest application, or sample values (SET-8). */
async function filePreview() {
  const [name, latest] = await Promise.all([
    loadProfileName(),
    prisma.application.findFirst({ where: { awaitingReview: false }, orderBy: { createdAt: "desc" }, select: { company: true, role: true } }),
  ]);
  return {
    name: name.trim() || "Jane Doe",
    company: latest?.company.trim() || "Ledgerly",
    role: latest?.role.trim() || "Senior Product Designer",
  };
}


/** "12.4 MB" */
function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

/** The About rows (SET-12). */
async function aboutFacts(): Promise<AboutFacts> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host")?.split(",")[0]?.trim() || requestHeaders.get("host") || "Unknown";
  const [[database], ai, applications] = await Promise.all([
    prisma.$queryRaw<{ size: bigint }[]>`SELECT pg_database_size(current_database()) AS size`,
    loadAiConfig(),
    prisma.application.count({ where: { awaitingReview: false } }),
  ]);
  return [
    { label: "Version", value: appVersion },
    { label: "Server", value: host },
    { label: "Database", value: `PostgreSQL · ${formatBytes(Number(database.size))}` },
    { label: "Sign-in", value: "set via DOSSIER_PASSWORD" },
    { label: "AI", value: [providerOption(ai.provider).name, ai.model].filter(Boolean).join(" · ") },
    { label: "Applications", value: String(applications) },
  ];
}

/** Settings → Public resume's props, sharing one resolved origin and profile lookup (#15, #21). */
async function publicResumeSectionProps(settings: Awaited<ReturnType<typeof loadSettings>>) {
  const [origin, profileId, profiles, themes] = await Promise.all([
    env.DOSSIER_PUBLIC_URL ? Promise.resolve(env.DOSSIER_PUBLIC_URL) : requestOrigin(),
    publicProfileId(settings),
    listProfiles(),
    loadThemes(),
  ]);
  const base = origin.replace(/\/+$/, "");
  return {
    initial: {
      on: settings.publicResume,
      profileId: profileId ?? "",
      profileMissing: profileId === null,
      profiles,
      fields: settings.publicFields,
      themeId: settings.visitorThemeId,
      themes: themes.map(({ id, name }) => ({ id, name })),
      origins: settings.publicOrigins,
      budgetUsd: settings.visitorBudgetUsd,
      renderedAt: settings.latestResumeRenderedAt,
    },
    address: `${base}/api/public/resume`,
    embedSnippet: `<script src="${base}${EMBED_SCRIPT_PATH}" async></script>`,
  };
}

/** Settings → Job search's portals, each with its update from the catalog (E23-5). */
async function jobSearchViewWithUpdates() {
  const config = await loadJobSearchConfig();
  return jobSearchView(config, await portalUpdates(config));
}

/** This UTC month's Visitor spend and reset time for Settings → Public resume (#18). */
async function visitorSpend(budgetUsd: number) {
  const { spentUsd, resetsAt } = await loadVisitorBudgetStatus(budgetUsd);
  return { spentUsd, resetsAt };
}
