import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { webhookSignature } from "@/lib/notifications/send";

import {
  INVALID_WEBHOOK_URL_MESSAGE,
  MAX_PORTFOLIO_WEBHOOKS,
  MAX_WEBHOOK_URL_LENGTH,
  normalizeWebhookUrl,
  PORTFOLIO_WEBHOOK_EVENT,
  portfolioWebhookRequest,
  profileApiUrl,
} from "./webhooks";

describe("portfolio webhooks (#28)", () => {
  it("normalizes valid http and https webhook URLs and rejects invalid ones", () => {
    expect(MAX_PORTFOLIO_WEBHOOKS).toBe(10);
    expect(MAX_WEBHOOK_URL_LENGTH).toBe(2000);
    expect(INVALID_WEBHOOK_URL_MESSAGE).toMatch(/http:\/\/ or https:\/\//);
    expect(normalizeWebhookUrl("  https://api.vercel.com/v1/integrations/deploy/prj_123/abc?ref=main  ")).toBe(
      "https://api.vercel.com/v1/integrations/deploy/prj_123/abc?ref=main",
    );
    expect(normalizeWebhookUrl("http://localhost:3998/webhook-sink")).toBe("http://localhost:3998/webhook-sink");
    expect(normalizeWebhookUrl("https://me.example")).toBe("https://me.example/");

    const longValid = `https://example.com/${"a".repeat(1000)}`;
    expect(normalizeWebhookUrl(longValid)).toBe(longValid);

    expect(normalizeWebhookUrl("")).toBeNull();
    expect(normalizeWebhookUrl("   ")).toBeNull();
    expect(normalizeWebhookUrl("not-a-url")).toBeNull();
    expect(normalizeWebhookUrl("ftp://example.com/hook")).toBeNull();
    expect(normalizeWebhookUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeWebhookUrl("https://*.example.com/hook")).toBeNull();
    expect(normalizeWebhookUrl(`https://example.com/${"a".repeat(MAX_WEBHOOK_URL_LENGTH)}`)).toBeNull();
  });

  it("builds a profile.changed payload and signs it the same way as notification webhooks", () => {
    const now = new Date("2026-12-21T15:00:00.500Z");
    const secret = "test-signing-secret";
    const { body, headers } = portfolioWebhookRequest(secret, now, "https://dossier.example/api/public/profile");

    expect(JSON.parse(body)).toEqual({
      event: "profile.changed",
      at: "2026-12-21T15:00:00.500Z",
      profileUrl: "https://dossier.example/api/public/profile",
    });

    const seconds = Math.floor(now.getTime() / 1000);
    const expectedHmac = createHmac("sha256", secret).update(`${seconds}.${body}`).digest("hex");
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["user-agent"]).toMatch(/^Dossier\//);
    expect(headers["x-dossier-event"]).toBe(PORTFOLIO_WEBHOOK_EVENT);
    expect(headers["x-dossier-signature"]).toBe(webhookSignature(secret, body, seconds));
    expect(headers["x-dossier-signature"]).toBe(`t=${seconds},v1=${expectedHmac}`);
  });

  it("allows profileUrl to be null when no public URL or last origin is known", () => {
    const now = new Date("2026-12-21T15:00:00.000Z");
    const { body } = portfolioWebhookRequest("secret", now, null);
    expect(JSON.parse(body)).toEqual({
      event: "profile.changed",
      at: "2026-12-21T15:00:00.000Z",
      profileUrl: null,
    });
    expect(profileApiUrl("https://dossier.example///")).toBe("https://dossier.example/api/public/profile");
    expect(profileApiUrl(null)).toBeNull();
    expect(profileApiUrl("")).toBeNull();
  });
});
