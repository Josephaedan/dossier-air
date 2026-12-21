import { beforeEach, describe, expect, it, vi } from "vitest";

const botid = vi.hoisted(() => ({ checkBotId: vi.fn() }));
const vercel = vi.hoisted(() => ({ onVercel: vi.fn(() => false) }));

vi.mock("botid/server", () => ({ checkBotId: botid.checkBotId }));
vi.mock("@/lib/pdf/browser-launch", () => ({ onVercel: vercel.onVercel }));

import { BOT_REJECTED_MESSAGE, verifyVisitorBot } from "./bot-check";

beforeEach(() => {
  botid.checkBotId.mockReset();
  vercel.onVercel.mockReset();
  vercel.onVercel.mockReturnValue(true);
});

describe("verifyVisitorBot", () => {
  it("skips checkBotId and allows requests when not running on Vercel", async () => {
    vercel.onVercel.mockReturnValue(false);
    botid.checkBotId.mockRejectedValue(new Error("The 'x-vercel-oidc-token' header is missing"));
    await expect(verifyVisitorBot()).resolves.toEqual({ ok: true });
    expect(botid.checkBotId).not.toHaveBeenCalled();
  });

  it("allows human requests on Vercel", async () => {
    botid.checkBotId.mockResolvedValue({ isHuman: true, isBot: false, isVerifiedBot: false, bypassed: false });
    await expect(verifyVisitorBot()).resolves.toEqual({ ok: true });
    expect(botid.checkBotId).toHaveBeenCalledTimes(1);
  });

  it("rejects automated bot requests with the shared Visitor message", async () => {
    botid.checkBotId.mockResolvedValue({ isHuman: false, isBot: true, isVerifiedBot: false, bypassed: false });
    await expect(verifyVisitorBot()).resolves.toEqual({
      ok: false,
      error: "Automated requests aren't allowed. Try again from a regular browser.",
    });
    expect(BOT_REJECTED_MESSAGE).toBe("Automated requests aren't allowed. Try again from a regular browser.");
  });

  it("rejects verified bots too on the AI-spending endpoint", async () => {
    botid.checkBotId.mockResolvedValue({ isHuman: false, isBot: true, isVerifiedBot: true, bypassed: false });
    await expect(verifyVisitorBot()).resolves.toEqual({
      ok: false,
      error: BOT_REJECTED_MESSAGE,
    });
  });

  it("never swallows errors on Vercel", async () => {
    botid.checkBotId.mockRejectedValue(new Error("`headers` was called outside a request scope."));
    await expect(verifyVisitorBot()).rejects.toThrow("outside a request scope");

    botid.checkBotId.mockRejectedValue(new Error("BotID upstream error"));
    await expect(verifyVisitorBot()).rejects.toThrow("BotID upstream error");
  });
});
