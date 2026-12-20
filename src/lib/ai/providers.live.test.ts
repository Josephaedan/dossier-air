import { describe, expect, it } from "vitest";
import { z } from "zod";

import { AnthropicProvider } from "./providers/anthropic";
import { MistralProvider } from "./providers/mistral";
import { OpenAICompatibleProvider } from "./providers/openai-compatible";
import type { AIProvider } from "./provider";
import { extractProfile } from "./tasks";
import { liveAiGateway, liveAnthropic, liveMistral } from "./test-live";

// Checks against real models, skipped unless asked for:
//
//   AI_LIVE=ai-gateway yarn vitest run src/lib/ai/providers.live.test.ts
//   AI_LIVE=anthropic yarn vitest run src/lib/ai/providers.live.test.ts
//   AI_LIVE=mistral yarn vitest run src/lib/ai/providers.live.test.ts
//
// Each key is DOSSIER_AI_KEY when that's set, or else the one saved in
// Settings → AI provider with that provider chosen. DOSSIER_AI_MODEL goes with
// DOSSIER_AI_KEY; without a model, Anthropic's checks use claude-haiku-4-5 and
// AI Gateway's use anthropic/claude-haiku-5-5.
//
// AI_LIVE takes a comma-separated list.

const live = new Set((process.env.AI_LIVE ?? "").split(",").map((name) => name.trim()));

const Posting = z.object({
  company: z.string(),
  role: z.string(),
  city: z.string(),
});
const posting = "Ledgerly is hiring a Senior Product Designer for its payments team in Amsterdam.";
const resume = `John Doe
Senior Product Designer · Utrecht, Netherlands · john.doe@example.com · example.com

Experience
Design Lead, Acme Payments, Utrecht | Mar 2021 to present
- Led the redesign of the payout flow
- Set up the design system in Figma
Product Designer, Fieldnote | 2017 – 2021
- Designed the mobile app's onboarding

Education
MSc Interaction Design, TU Delft, 2015 – 2017

Skills: Figma, Design systems, User research
Languages: Dutch (native), English (fluent)`;

function checks(name: string, make: () => AIProvider, model: string) {
  // The first call may have to load the model into memory.
  describe(name, { timeout: 300_000 }, () => {
    it("answers a prompt and a connection test", async () => {
      const provider = make();
      const text = await provider.complete({
        task: "connection-check",
        system: "Answer in one short sentence.",
        messages: [{ role: "user", content: "What colour is the sky on a clear day?" }],
        creativity: "FAITHFUL",
      });
      expect(text.toLowerCase()).toContain("blue");
      expect(await provider.test()).toMatchObject({ model, latencyMs: expect.any(Number) });
    });

    it("returns JSON that matches a schema", async () => {
      const result = await make().complete({
        task: "extract-posting",
        system: "Extract the job details from the posting.",
        messages: [{ role: "user", content: posting }],
        schema: Posting,
        schemaName: "posting",
      });
      expect(result).toMatchObject({ company: "Ledgerly", city: "Amsterdam" });
      expect(result.role).toMatch(/product designer/i);
    });

    it("lists its models", async () => {
      expect(await make().listModels()).toContain(model);
    });
  });
}

const anthropic = live.has("anthropic") ? await liveAnthropic() : null;

describe.runIf(anthropic)("live: Anthropic", () => {
  const { key, model } = anthropic ?? { key: "", model: "" };
  const make = (apiKey = key) => new AnthropicProvider("https://api.anthropic.com", apiKey, model, 120_000);
  checks("Messages API", () => make(), model);

  // The profile's schema is more than structured output takes, so it goes in the prompt (#230).
  it("imports a profile from a resume", { timeout: 300_000 }, async () => {
    const { data } = await extractProfile(make(), { resume }, { creativity: "FAITHFUL", strict: true, language: null });
    expect(data.basics).toMatchObject({ name: "John Doe", email: "john.doe@example.com", city: "Utrecht" });
    expect(data.experience.map((entry) => entry.company)).toEqual(["Acme Payments", "Fieldnote"]);
    expect(data.education).toHaveLength(1);
    expect(data.skills.length).toBeGreaterThanOrEqual(3);
  });

  it("refuses a wrong key in plain words", async () => {
    await expect(make("sk-ant-wrong").test()).rejects.toMatchObject({ kind: "auth" });
  });
});

const mistral = live.has("mistral") ? await liveMistral() : null;

describe.runIf(mistral)("live: Mistral", () => {
  const { key, model } = mistral ?? { key: "", model: "" };
  const make = (apiKey = key) => new MistralProvider("https://api.mistral.ai/v1", apiKey, model, 120_000);
  checks("chat completions", () => make(), model);

  it("answers a reading task in plain JSON", async () => {
    const result = await make().complete({
      task: "extract-posting",
      system: "Extract the job details from the posting.",
      messages: [{ role: "user", content: posting }],
      schema: Posting,
      schemaName: "posting",
      effort: "low",
    });
    expect(result).toMatchObject({ company: "Ledgerly", city: "Amsterdam" });
  });

  it("refuses a wrong key in plain words", async () => {
    await expect(make("wrong-key").test()).rejects.toMatchObject({ kind: "auth" });
  });
});

const gateway = live.has("ai-gateway") ? await liveAiGateway() : null;

describe.runIf(gateway)("live: Vercel AI Gateway", () => {
  const { key, model } = gateway ?? { key: "", model: "" };
  const make = (name = model) => new OpenAICompatibleProvider("AI_GATEWAY", "https://ai-gateway.vercel.sh/v1", key, name, 300_000);
  checks("OpenAI-compatible endpoint", () => make(), model);

  it("answers a reading task in plain JSON", async () => {
    const result = await make().complete({
      task: "extract-posting",
      system: "Extract the job details from the posting.",
      messages: [{ role: "user", content: posting }],
      schema: Posting,
      schemaName: "posting",
      effort: "low",
    });
    expect(result).toMatchObject({ company: "Ledgerly", city: "Amsterdam" });
  });

  it("refuses a model it doesn't have", async () => {
    await expect(make("no-such-model").test()).rejects.toMatchObject({ kind: "model" });
  });
});
