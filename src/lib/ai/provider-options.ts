import { AiProvider } from "@/generated/prisma/enums";

/** The provider cards in Settings → AI provider (SET-1), as in the prototype's `PROVIDERS`. Hosted only (ADR-0005). */
export const PROVIDER_OPTIONS: readonly {
  value: AiProvider;
  name: string;
  /** Who receives the data, for the privacy notes; null when it's whoever runs the server. */
  vendor: string | null;
  description: string;
  tag: string;
  /** Filled in when the card is picked; empty means "type your server's address". */
  defaultUrl: string;
  urlPlaceholder: string;
  /** Shown under the address. */
  urlHint?: string;
  defaultModel: string;
  /** The key field: every hosted provider takes one. `hint` says what to know about it. */
  apiKey: { label: string; hint?: string };
}[] = [
  {
    value: AiProvider.AI_GATEWAY,
    name: "Vercel AI Gateway",
    vendor: "Vercel",
    description: "Models from many companies through one key, billed by Vercel. The default for a new deployment.",
    tag: "Hosted · pay per use",
    defaultUrl: "https://ai-gateway.vercel.sh/v1",
    urlPlaceholder: "https://ai-gateway.vercel.sh/v1",
    defaultModel: "anthropic/claude-sonnet-5-5",
    apiKey: { label: "AI Gateway API key", hint: "Create one in Vercel's dashboard under AI Gateway." },
  },
  {
    value: AiProvider.OPENAI,
    name: "OpenAI-compatible",
    vendor: null,
    description: "Any server that speaks the OpenAI API, hosted or on your network.",
    tag: "Bring your own endpoint",
    defaultUrl: "",
    urlPlaceholder: "https://api.openai.com/v1",
    defaultModel: "",
    apiKey: { label: "API key" },
  },
  {
    value: AiProvider.ANTHROPIC,
    name: "Anthropic",
    vendor: "Anthropic",
    description: "Claude models through your own API key.",
    tag: "Hosted · pay per use",
    defaultUrl: "https://api.anthropic.com",
    urlPlaceholder: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-5-5",
    apiKey: { label: "API key" },
  },
  {
    value: AiProvider.MISTRAL,
    name: "Mistral",
    vendor: "Mistral",
    description: "Mistral's models through your own API key.",
    tag: "Hosted · pay per use",
    defaultUrl: "https://api.mistral.ai/v1",
    urlPlaceholder: "https://api.mistral.ai/v1",
    defaultModel: "mistral-small-2603",
    apiKey: { label: "API key" },
  },
];

export function providerOption(provider: AiProvider) {
  return PROVIDER_OPTIONS.find((option) => option.value === provider)!;
}

/** What one AI request may take, in seconds, unless Settings or DOSSIER_AI_TIMEOUT_SECONDS says otherwise. */
export const DEFAULT_TIMEOUT_SECONDS = {
  hosted: 120,
} as const;

/** The timeout Settings → AI provider takes (public issue 118): from 5 seconds to an hour. */
export const AI_TIMEOUT_LIMITS = { min: 5, max: 3_600 } as const;

/** The timeout a provider gets when Settings and DOSSIER_AI_TIMEOUT_SECONDS say nothing, in seconds. */
export const defaultTimeoutSeconds = (): number => DEFAULT_TIMEOUT_SECONDS.hosted;

/** What people see when a saved key can't be decrypted, e.g. after DOSSIER_SECRET changed. */
export const API_KEY_UNREADABLE = "Your saved API key can't be read. Please enter it again.";

/** What Settings may know about the API key: never the key itself. */
export type KeyState = "none" | "set" | "unreadable" | "env";

/** What the AI provider section starts from. */
export type AiSettingsView = {
  provider: AiProvider;
  baseUrl: string;
  model: string;
  keyState: KeyState;
  /** The saved key's last four characters (ST4), or null. */
  keyEnding: string | null;
  /** The last connection test of what's chosen (E34-1), or null. */
  test: { at: string; ok: boolean; seconds: number | null; error: string | null } | null;
  /** Saved in Settings; null for DOSSIER_AI_TIMEOUT_SECONDS's, or the provider's own. */
  timeoutSeconds: number | null;
  /** DOSSIER_AI_TIMEOUT_SECONDS, if it's set. */
  envTimeoutSeconds: number | null;
  /** "Thinking" (E37-7); missing for a view that has none of its own, which is Automatic. */
  thinking?: Thinking;
};

/** Whether the model may think before it answers (E37-7, public issue 181): as the server decides, or not at all. */
export type Thinking = "auto" | "off";

/** The providers "Thinking" applies to: an OpenAI-compatible server it can be told about. Anthropic and Mistral are asked in their own ways, and AI Gateway routes to models that differ. */
export const takesThinking = (provider: AiProvider) => provider === AiProvider.OPENAI;
