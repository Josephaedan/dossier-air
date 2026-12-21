import "server-only";

import { AiProvider } from "@/generated/prisma/enums";
import type { UsageSink } from "@/lib/usage";
import { recordUsage } from "@/lib/usage-data";

import { loadAiConfig, type AiConfig } from "./config";
import { AiError } from "./errors";
import type { AIProvider } from "./provider";
import { AnthropicProvider } from "./providers/anthropic";
import { MistralProvider } from "./providers/mistral";
import { OpenAICompatibleProvider } from "./providers/openai-compatible";
import { namedWhenUnreachable } from "./unreachable";

export { AiError } from "./errors";
export type { AIProvider,    } from "./provider";

/**
 * A provider for `config`, keeping each answer's tokens via `onUsage` (defaults
 * to the Owner's Usage screen). A saved key that can't be read stops hosted
 * providers with a clear message, and one that can't be reached says which
 * provider and address it is (E37-2).
 */
export function createProvider(config: AiConfig, onUsage: UsageSink = recordUsage): AIProvider {
  return namedWhenUnreachable(providerFor(config, onUsage), config.provider, config.baseUrl);
}

function providerFor(config: AiConfig, onUsage: UsageSink): AIProvider {
  const { provider, baseUrl, model, apiKey, apiKeyProblem, timeoutMs, thinking } = config;
  if (apiKeyProblem) throw AiError.config(apiKeyProblem);
  switch (provider) {
    case AiProvider.AI_GATEWAY:
      return new OpenAICompatibleProvider("AI_GATEWAY", baseUrl, apiKey, model, timeoutMs, onUsage);
    case AiProvider.OPENAI:
      return new OpenAICompatibleProvider("OPENAI", baseUrl, apiKey, model, timeoutMs, onUsage, thinking);
    case AiProvider.ANTHROPIC:
      return new AnthropicProvider(baseUrl, apiKey, model, timeoutMs, onUsage);
    case AiProvider.MISTRAL:
      return new MistralProvider(baseUrl, apiKey, model, timeoutMs, onUsage);
  }
}

/** The provider configured in Settings, or by the DOSSIER_AI_* variables. */
export async function getAiProvider(onUsage: UsageSink = recordUsage): Promise<AIProvider> {
  return createProvider(await loadAiConfig(), onUsage);
}
