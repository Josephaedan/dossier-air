import "server-only";

import { randomBytes } from "node:crypto";

import type { PortfolioWebhook } from "@/generated/prisma/client";
import { env } from "@/lib/env";
import { webhookSignature } from "@/lib/notifications/send";
import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret, PORTFOLIO_WEBHOOK_SECRET, SecretUnreadable } from "@/lib/secrets";
import { loadSettings } from "@/lib/settings-data";
import { appVersion } from "@/lib/version";

/** Most "profile changed" webhooks the Owner can configure. */
export const MAX_PORTFOLIO_WEBHOOKS = 10;
/** Event name sent in both the payload and `X-Dossier-Event`. */
export const PORTFOLIO_WEBHOOK_EVENT = "profile.changed";

const MAX_WEBHOOK_URL_LENGTH = 500;
const TIMEOUT_MS = 15_000;

/** What Settings shows for one webhook: never its encrypted or plaintext secret. */
export type PortfolioWebhookView = {
  id: string;
  url: string;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
  createdAt: string;
};

/**
 * Normalizes a webhook URL (`http:` or `https:`, non-empty hostname, no
 * wildcards, max 500 chars), or returns null when invalid.
 */
export function normalizeWebhookUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > MAX_WEBHOOK_URL_LENGTH) return null;
  try {
    const url = new URL(trimmed);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || !url.hostname || url.hostname.includes("*")) {
      return null;
    }
    const normalized = url.toString();
    return normalized.length <= MAX_WEBHOOK_URL_LENGTH ? normalized : null;
  } catch {
    return null;
  }
}

/** Absolute Content API URL from a base origin, or null when no origin is known. */
export function profileApiUrl(base: string | null | undefined): string | null {
  const trimmed = base?.trim().replace(/\/+$/, "");
  return trimmed ? `${trimmed}/api/public/profile` : null;
}

/**
 * Builds the JSON body and headers for a `profile.changed` webhook delivery,
 * signed the same way as notification webhooks (`t=<unix>,v1=<hex HMAC-SHA256>`).
 */
export function portfolioWebhookRequest(
  secret: string,
  now: Date,
  profileUrl: string | null,
): { body: string; headers: Record<string, string> } {
  const body = JSON.stringify({
    event: PORTFOLIO_WEBHOOK_EVENT,
    at: now.toISOString(),
    profileUrl,
  });
  const seconds = Math.floor(now.getTime() / 1000);
  return {
    body,
    headers: {
      "content-type": "application/json",
      "user-agent": `Dossier/${appVersion}`,
      "x-dossier-event": PORTFOLIO_WEBHOOK_EVENT,
      "x-dossier-signature": webhookSignature(secret, body, seconds),
    },
  };
}

function toView(row: PortfolioWebhook): PortfolioWebhookView {
  return {
    id: row.id,
    url: row.url,
    lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
    lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null,
    lastStatus: row.lastStatus,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Lists all configured Portfolio webhooks without exposing signing secrets. */
export async function listPortfolioWebhooks(): Promise<PortfolioWebhookView[]> {
  const rows = await prisma.portfolioWebhook.findMany({ orderBy: { createdAt: "asc" } });
  return rows.map(toView);
}

/**
 * Adds a webhook URL with an encrypted signing secret (auto-generated as 32
 * random bytes in hex if omitted). Returns the plaintext secret once.
 */
export async function addPortfolioWebhook(
  url: string,
  secret?: string,
): Promise<{ webhook: PortfolioWebhookView; secret: string }> {
  const normalized = normalizeWebhookUrl(url);
  if (!normalized) throw new Error("Enter a valid http:// or https:// webhook URL.");
  const count = await prisma.portfolioWebhook.count();
  if (count >= MAX_PORTFOLIO_WEBHOOKS) {
    throw new Error(`That's ${MAX_PORTFOLIO_WEBHOOKS} webhooks already. Remove one first.`);
  }
  const signingSecret = secret?.trim() || randomBytes(32).toString("hex");
  const row = await prisma.portfolioWebhook.create({
    data: {
      url: normalized,
      secretEnc: encryptSecret(PORTFOLIO_WEBHOOK_SECRET, signingSecret),
    },
  });
  return { webhook: toView(row), secret: signingSecret };
}

/** Removes a Portfolio webhook by id. */
export async function removePortfolioWebhook(id: string): Promise<void> {
  await prisma.portfolioWebhook.deleteMany({ where: { id } });
}

function httpErrorMessage(status: number): string {
  if (status === 401 || status === 403) return `The webhook refused it (${status}): check the URL or hook settings.`;
  if (status === 404) return "The webhook answered 404: check the address.";
  if (status === 429) return "The webhook is limiting requests (429).";
  return `The webhook answered ${status}.`;
}

/**
 * Calls every configured webhook with a signed `profile.changed` POST. One
 * failing webhook never blocks the others; failures are recorded on the row
 * and retried automatically on the next Public profile change.
 */
export async function deliverPortfolioWebhooks({
  now = new Date(),
  fetchImpl = fetch,
}: {
  now?: Date;
  fetchImpl?: typeof fetch;
} = {}): Promise<{ attempted: number; succeeded: number; failed: number }> {
  const rows = await prisma.portfolioWebhook.findMany({ orderBy: { createdAt: "asc" } });
  if (rows.length === 0) return { attempted: 0, succeeded: 0, failed: 0 };

  const settings = await loadSettings();
  const profileUrl = profileApiUrl(env.DOSSIER_PUBLIC_URL ?? settings.lastOrigin);

  let succeeded = 0;
  let failed = 0;

  await Promise.all(
    rows.map(async (row) => {
      let secret: string;
      try {
        secret = decryptSecret(PORTFOLIO_WEBHOOK_SECRET, row.secretEnc);
      } catch (error) {
        if (error instanceof SecretUnreadable) {
          failed += 1;
          await prisma.portfolioWebhook.update({
            where: { id: row.id },
            data: {
              lastAttemptAt: now,
              lastStatus: null,
              lastError: "The saved signing secret can't be read. Remove and re-add this webhook.",
            },
          });
          return;
        }
        throw error;
      }

      const { body, headers } = portfolioWebhookRequest(secret, now, profileUrl);
      let status: number | null = null;
      let errorMessage: string | null = null;
      try {
        const response = await fetchImpl(row.url, {
          method: "POST",
          headers,
          body,
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        status = response.status;
        await response.body?.cancel().catch(() => {});
        if (!response.ok) {
          errorMessage = httpErrorMessage(response.status);
        }
      } catch (error) {
        const name = error instanceof Error ? error.name : "";
        errorMessage =
          name === "TimeoutError"
            ? "The webhook didn't answer within 15 seconds."
            : "Couldn't reach the webhook: check the address.";
      }

      if (errorMessage === null) {
        succeeded += 1;
        await prisma.portfolioWebhook.update({
          where: { id: row.id },
          data: {
            lastAttemptAt: now,
            lastSuccessAt: now,
            lastStatus: status,
            lastError: null,
          },
        });
      } else {
        failed += 1;
        await prisma.portfolioWebhook.update({
          where: { id: row.id },
          data: {
            lastAttemptAt: now,
            lastStatus: status,
            lastError: errorMessage,
          },
        });
      }
    }),
  );

  return { attempted: rows.length, succeeded, failed };
}
