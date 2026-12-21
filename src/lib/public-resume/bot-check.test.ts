import { beforeEach, describe, expect, it, vi } from "vitest";

const botid = vi.hoisted(() => ({ checkBotId: vi.fn() }));
const mockEnv = vi.hoisted(() => ({ VERCEL: undefined as string | undefined }));

vi.mock("botid/server", () => ({ checkBotId: botid.checkBotId }));
vi.mock("@/lib/env", () => ({ env: mockEnv }));

import { BOT_REJECTED_MESSAGE, verifyVisitorBot } from "./bot-check";

const request = () => new Request("https://dossier.example/api/public/tailor", { method: "POST" });

beforeEach(() => {
  botid.checkBotId.mockReset();
  mockEnv.VERCEL = undefined;
});

describe("verifyVisitorBot", () => {
  it("allows human requests", async () => {
    botid.checkBotId.mockResolvedValue({ isHuman: true, isBot: false, isVerifiedBot: false, bypassed: false });
    await expect(verifyVisitorBot(request())).resolves.toEqual({ ok: true });
    expect(botid.checkBotId).toHaveBeenCalledTimes(1);
  });

  it("rejects automated bot requests with the shared Visitor message", async () => {
    botid.checkBotId.mockResolvedValue({ isHuman: false, isBot: true, isVerifiedBot: false, bypassed: false });
    await expect(verifyVisitorBot(request())).resolves.toEqual({
      ok: false,
      error: "Automated requests aren't allowed. Try again from a regular browser.",
    });
    expect(BOT_REJECTED_MESSAGE).toBe("Automated requests aren't allowed. Try again from a regular browser.");
  });

  it("allows verified bots", async () => {
    botid.checkBotId.mockResolvedValue({ isHuman: false, isBot: true, isVerifiedBot: true, bypassed: false });
    await expect(verifyVisitorBot(request())).resolves.toEqual({ ok: true });
  });

  it("allows outside-request-scope errors only outside Vercel", async () => {
    botid.checkBotId.mockRejectedValue(new Error("`headers` was called outside a request scope."));
    await expect(verifyVisitorBot(request())).resolves.toEqual({ ok: true });

    mockEnv.VERCEL = "1";
    await expect(verifyVisitorBot(request())).rejects.toThrow("outside a request scope");
  });

  it("propagates non-scope errors both outside and on Vercel", async () => {
    botid.checkBotId.mockRejectedValue(new Error("BotID upstream error"));
    await expect(verifyVisitorBot(request())).rejects.toThrow("BotID upstream error");

    mockEnv.VERCEL = "1";
    await expect(verifyVisitorBot(request())).rejects.toThrow("BotID upstream error");
  });
});
